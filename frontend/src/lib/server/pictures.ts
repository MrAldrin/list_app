// Pictures on items, and saved pictures of links in notes. SQLite has one row per
// picture; the JPEG files are in a folder beside the database. A row without a file
// shows no picture. A file without a row is unreachable, and the daily sweep removes it.
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { renameSync } from 'node:fs';
import { join } from 'node:path';
import { SqliteClient } from '@effect/sql-sqlite-bun';
import { Effect, Schema } from 'effect';
import { RequestUid } from '#lib/contracts/v1/common.ts';
import { noteLinks } from '#lib/note-links.ts';
import { MAX_ITEM_PICTURES, MAX_PICTURE_SIDE } from '#lib/picture-limits.ts';
import { ApiError, apiError } from './api';
import { fetchLinkImage } from './link-image';
import { wakeRoomStreams } from './live-streams';
import { uuid } from './op-domain';
import { requireRoomAccess } from './room-access';
import { ServerConfig } from './server-config';
import { requireShareAccess } from './share-access';

/** All pictures together. The volume also holds the database, which must never run out of room. */
export const PICTURE_STORAGE_LIMIT = 300_000_000;
const LINK_PICTURE_SIDE = 800;
/** Refuse a picture with more pixels than this before it is unpacked in memory. */
const MAX_PIXELS = 25_000_000;
const ORPHAN_FILE_MS = 60 * 60 * 1000;

export type Access =
	{ kind: 'room'; slug: string; token: string | null } | { kind: 'share'; token: string };

const folders = Effect.map(ServerConfig, ({ filename }) => {
	const root = `${filename.replace(/\.db$/, '')}-pictures`;
	return { items: join(root, 'items'), links: join(root, 'links') };
});
const linkFile = (url: string) => `${createHash('sha256').update(url).digest('hex')}.jpg`;

// One at a time: an unpacked picture can take 100 MB of memory.
const imageWork = Effect.unsafeMakeSemaphore(1);
/** Makes a new small JPEG. This also removes hidden data, such as where a photo was taken. */
function compress(data: Uint8Array, side: number) {
	return Effect.tryPromise({
		try: () =>
			new Bun.Image(data, { maxPixels: MAX_PIXELS })
				.resize(side, side, { fit: 'inside', withoutEnlargement: true })
				.jpeg({ quality: 80 })
				.buffer(),
		catch: () => apiError(422, 'invalid_request', 'This picture could not be read.')
	}).pipe(imageWork.withPermits(1));
}

// Call these inside the transaction for the read or write.
function requireScope(access: Access) {
	return access.kind === 'room'
		? Effect.map(requireRoomAccess(access.slug, access.token), ({ id }) => ({
				roomId: id,
				listId: null as number | null
			}))
		: Effect.map(requireShareAccess(access.token), ({ id, roomId }) => ({
				roomId,
				listId: id as number | null
			}));
}
const isUid = Schema.is(RequestUid);

function requireItem(access: Access, itemUid: string) {
	return Effect.gen(function* () {
		const { roomId, listId } = yield* requireScope(access);
		if (!isUid(itemUid)) return yield* apiError(404, 'item_unavailable');
		const sql = yield* SqliteClient.SqliteClient;
		const [item] = yield* sql<{ id: number; list_id: number; description: string | null }>`
			SELECT i.id, i.list_id, i.description FROM items AS i JOIN lists AS l ON l.id = i.list_id
			WHERE i.uid = ${uuid(itemUid)} AND l.room_id = ${roomId}
				AND (${listId} IS NULL OR l.id = ${listId})
		`;
		if (!item) return yield* apiError(404, 'item_unavailable');
		return { ...item, roomId };
	});
}

function findPicture(access: Access, pictureUid: string) {
	return Effect.gen(function* () {
		const { roomId, listId } = yield* requireScope(access);
		if (!isUid(pictureUid)) return undefined;
		const sql = yield* SqliteClient.SqliteClient;
		const [picture] = yield* sql<{ uid: string }>`
			SELECT p.uid FROM item_pictures AS p
			JOIN items AS i ON i.id = p.item_id JOIN lists AS l ON l.id = i.list_id
			WHERE p.uid = ${uuid(pictureUid)} AND l.room_id = ${roomId}
				AND (${listId} IS NULL OR l.id = ${listId})
		`;
		return picture && { uid: picture.uid, roomId };
	});
}

function requireStorage(extra: number) {
	return Effect.gen(function* () {
		const sql = yield* SqliteClient.SqliteClient;
		const [{ used }] = yield* sql<{ used: number }>`
			SELECT (SELECT COALESCE(SUM(size), 0) FROM item_pictures)
				+ (SELECT COALESCE(SUM(size), 0) FROM link_pictures) AS used
		`;
		if (used + extra > PICTURE_STORAGE_LIMIT) return yield* apiError(409, 'picture_storage_full');
	});
}

/** Writes the file, then runs `save` and gives the file its name in one transaction. */
function storeFile<A, E, R>(path: string, data: Uint8Array, save: Effect.Effect<A, E, R>) {
	return Effect.gen(function* () {
		const sql = yield* SqliteClient.SqliteClient;
		const temporary = `${path}.${randomUUID()}.tmp`;
		return yield* Effect.tryPromise({
			try: () => writeFile(temporary, data, { flag: 'wx', mode: 0o600 }),
			catch: () => apiError(503, 'unavailable')
		}).pipe(
			Effect.zipRight(
				sql.withTransaction(
					save.pipe(
						Effect.tap(() =>
							Effect.try({
								try: () => renameSync(temporary, path),
								catch: () => apiError(503, 'unavailable')
							})
						)
					)
				)
			),
			Effect.ensuring(Effect.promise(() => rm(temporary, { force: true }).catch(() => undefined)))
		);
	});
}

const readStored = (path: string) =>
	Effect.promise(() => readFile(path).catch(() => null)).pipe(
		Effect.map((data): Uint8Array<ArrayBuffer> | null => data && new Uint8Array(data))
	);

/** Adds a picture. The browser chooses the uid, so sending it twice adds it once. */
export function addPicture(
	access: Access,
	pictureUid: string,
	itemUid: string,
	readBody: () => Promise<Uint8Array>
) {
	return Effect.gen(function* () {
		const sql = yield* SqliteClient.SqliteClient;
		const check = Effect.gen(function* () {
			const item = yield* requireItem(access, itemUid);
			if (!isUid(pictureUid)) return yield* apiError(422, 'invalid_request');
			const uid = uuid(pictureUid);
			const [known] = yield* sql<{ item_id: number | null }>`
				SELECT item_id FROM item_pictures WHERE uid = ${uid}
			`;
			if (known && known.item_id !== item.id) return yield* apiError(422, 'invalid_request');
			if (known) return { ...item, uid, known: true };
			const [{ n }] = yield* sql<{ n: number }>`
				SELECT COUNT(*) AS n FROM item_pictures WHERE item_id = ${item.id}
			`;
			if (n >= MAX_ITEM_PICTURES) return yield* apiError(409, 'too_many_pictures');
			return { ...item, uid, known: false };
		});
		// Refuse before reading and unpacking. The state can change meanwhile, so check again below.
		const { uid, known } = yield* sql.withTransaction(check);
		if (known) return;
		const body = yield* Effect.tryPromise({
			try: readBody,
			// The connection broke, or the body is too large.
			catch: (error) => (error instanceof ApiError ? error : apiError(400, 'invalid_request'))
		});
		const data = yield* compress(body, MAX_PICTURE_SIDE);
		const { items } = yield* folders;
		const roomId = yield* storeFile(
			join(items, `${uid}.jpg`),
			data,
			Effect.gen(function* () {
				const item = yield* check;
				if (!item.known) {
					yield* requireStorage(data.length);
					const sha256 = createHash('sha256').update(data).digest('hex');
					yield* sql`
						INSERT INTO item_pictures (uid, list_id, item_id, size, sha256)
						VALUES (${uid}, ${item.list_id}, ${item.id}, ${data.length}, ${sha256})
					`;
				}
				return item.roomId;
			})
		);
		wakeRoomStreams(roomId);
	});
}

export function readPicture(access: Access, pictureUid: string) {
	return Effect.gen(function* () {
		const sql = yield* SqliteClient.SqliteClient;
		const picture = yield* sql.withTransaction(findPicture(access, pictureUid));
		if (!picture) return yield* apiError(404, 'picture_unavailable');
		const data = yield* readStored(join((yield* folders).items, `${picture.uid}.jpg`));
		return data ?? (yield* apiError(404, 'picture_unavailable'));
	});
}

/** Deletes a picture for good. A picture that is already gone is a success. */
export function deletePicture(access: Access, pictureUid: string) {
	return Effect.gen(function* () {
		const sql = yield* SqliteClient.SqliteClient;
		const picture = yield* sql.withTransaction(
			Effect.gen(function* () {
				const found = yield* findPicture(access, pictureUid);
				if (found) yield* sql`DELETE FROM item_pictures WHERE uid = ${found.uid}`;
				return found;
			})
		);
		if (!picture) return;
		wakeRoomStreams(picture.roomId);
		const file = join((yield* folders).items, `${picture.uid}.jpg`);
		// The sweep removes the file if this fails.
		yield* Effect.promise(() => rm(file, { force: true }).catch(() => undefined));
	});
}

// Several phones can open the same item at once: fetch each link once.
const fetching = new Map<string, Promise<Uint8Array | null>>();
const MAX_FETCHES = 6;
function fetchOnce(url: string) {
	const running = fetching.get(url);
	if (running) return running;
	const started = fetchLinkImage(url).finally(() => fetching.delete(url));
	fetching.set(url, started);
	return started;
}

/** The saved picture of a link in the item's description, or null when it has none. */
export function readLinkPicture(access: Access, itemUid: string, url: string) {
	return Effect.gen(function* () {
		const sql = yield* SqliteClient.SqliteClient;
		const known = yield* sql.withTransaction(
			Effect.gen(function* () {
				const { description } = yield* requireItem(access, itemUid);
				// Never fetch an address that is not in the note.
				if (!noteLinks(description ?? '').includes(url))
					return yield* apiError(404, 'picture_unavailable');
				const [row] = yield* sql<{ size: number | null; recent: number }>`
					SELECT size, checked_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-1 day') AS recent
					FROM link_pictures WHERE url = ${url}
				`;
				return row;
			})
		);
		const path = join((yield* folders).links, linkFile(url));
		if (known?.size) {
			const saved = yield* readStored(path);
			if (saved) return saved;
		} else if (known?.recent) return null;

		if (!fetching.has(url) && fetching.size >= MAX_FETCHES) return null;
		const original = yield* Effect.promise(() => fetchOnce(url));
		const data = original
			? yield* compress(original, LINK_PICTURE_SIDE).pipe(
					Effect.catchAll(() => Effect.succeed(null))
				)
			: null;
		const save = sql`
			INSERT INTO link_pictures (url, size, checked_at)
			VALUES (${url}, ${data?.length ?? null}, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
			ON CONFLICT(url) DO UPDATE SET size = excluded.size, checked_at = excluded.checked_at
		`;
		if (!data) {
			yield* save;
			return null;
		}
		return yield* storeFile(
			path,
			data,
			requireStorage(data.length).pipe(Effect.zipRight(save))
		).pipe(
			Effect.as(new Uint8Array(data)),
			Effect.catchTag('ApiError', () => Effect.succeed(null))
		);
	});
}

async function removeOrphans(folder: string, keep: ReadonlySet<string>) {
	for (const name of await readdir(folder)) {
		if (keep.has(name)) continue;
		const file = join(folder, name);
		// A newer file can belong to an upload that is not saved yet.
		const { mtimeMs } = await stat(file);
		if (Date.now() - mtimeMs > ORPHAN_FILE_MS) await rm(file, { force: true });
	}
}

export const sweepPictures = Effect.gen(function* () {
	const sql = yield* SqliteClient.SqliteClient;
	const { items, links } = yield* folders;
	yield* sql`
		DELETE FROM item_pictures
		WHERE item_id IS NULL AND COALESCE(detached_at, '') < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-7 days')
	`;
	yield* sql`
		DELETE FROM link_pictures
		WHERE NOT EXISTS (SELECT 1 FROM items WHERE instr(description, link_pictures.url))
			OR (size IS NULL AND checked_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-1 day'))
	`;
	const pictures = yield* sql<{ uid: string }>`SELECT uid FROM item_pictures`;
	const saved = yield* sql<{ url: string }>`SELECT url FROM link_pictures WHERE size IS NOT NULL`;
	yield* Effect.tryPromise(async () => {
		await removeOrphans(items, new Set(pictures.map(({ uid }) => `${uid}.jpg`)));
		await removeOrphans(links, new Set(saved.map(({ url }) => linkFile(url))));
	});
});

// Run at startup and once per day. Shutdown stops the scoped timer.
export const maintainPictures = Effect.gen(function* () {
	const { items, links } = yield* folders;
	yield* Effect.tryPromise(async () => {
		await mkdir(items, { recursive: true, mode: 0o700 });
		await mkdir(links, { recursive: true, mode: 0o700 });
	});
	const sweep = sweepPictures.pipe(
		Effect.catchAll(() => Effect.logWarning('Could not remove old pictures'))
	);
	yield* sweep;
	yield* Effect.forkScoped(Effect.forever(Effect.sleep('1 day').pipe(Effect.zipRight(sweep))));
});

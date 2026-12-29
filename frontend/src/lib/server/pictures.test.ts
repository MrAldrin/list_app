import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	utimesSync,
	writeFileSync
} from 'node:fs';
import { join } from 'node:path';
import { Effect } from 'effect';
import { beforeEach, expect, it, vi } from 'vitest';
import {
	client,
	id,
	op,
	pictureSize,
	room,
	serverDatabase,
	signedInClient,
	stockedList,
	testJpeg
} from '../test-support/server';

const fetchLinkImage = vi.hoisted(() => vi.fn<(url: string) => Promise<Uint8Array | null>>());
vi.mock('./link-image', () => ({ fetchLinkImage }));

const db = serverDatabase();
const jpeg = testJpeg();
type Client = ReturnType<typeof client>;
beforeEach(() => fetchLinkImage.mockReset().mockResolvedValue(null));

const folder = (name: 'items' | 'links') =>
	join(`${process.env.DB_PATH!.replace(/\.db$/, '')}-pictures`, name);
const put = (
	c: Client,
	item: string,
	{ uid = id() as string, scope = room, body = jpeg as Uint8Array, type = 'image/jpeg' } = {}
) => c.request('PUT', `${scope}/pictures/${uid}?item=${item}`, body, { 'content-type': type });
const get = (c: Client, uid: string, scope = room, headers = {}) =>
	c.request('GET', `${scope}/pictures/${uid}`, undefined, headers);
const code = async (response: Response) => [response.status, (await response.json()).error.code];
async function add(c: Client, item: string, scope = room) {
	const uid = id();
	expect((await put(c, item, { uid, scope })).status).toBe(204);
	return uid;
}
async function shareOf(c: Client, list: string) {
	const { token } = await c.json('GET', `${room}/lists/${list}/share-link`);
	return `/share/${token}`;
}
const sweep = async () => {
	const { runtime } = await import('./runtime');
	await runtime.runPromise((await import('./pictures')).sweepPictures);
};

it('adds, shows and deletes a picture, and every change reaches other phones', async () => {
	const c = signedInClient(db());
	const { item_uid } = await stockedList(c);
	const before = await c.feed();
	expect(before.items[0].pictures).toEqual([]);

	const uid = await add(c, item_uid);
	const added = await c.feed(room, before.seq);
	expect(added.items).toEqual([expect.objectContaining({ uid: item_uid, pictures: [uid] })]);
	expect(added.seq).toBeGreaterThan(before.seq);

	const shown = await get(c, uid);
	expect(shown.status).toBe(200);
	expect(shown.headers.get('content-type')).toBe('image/jpeg');
	expect(shown.headers.get('cache-control')).toBe('private, no-cache');
	expect(shown.headers.get('x-content-type-options')).toBe('nosniff');
	expect(await pictureSize(new Uint8Array(await shown.arrayBuffer()))).toEqual({
		width: 40,
		height: 30
	});
	const same = await get(c, uid, room, { 'if-none-match': shown.headers.get('etag') });
	expect([same.status, await same.text()]).toEqual([304, '']);

	expect((await c.request('DELETE', `${room}/pictures/${uid}`)).status).toBe(204);
	expect((await c.request('DELETE', `${room}/pictures/${uid}`)).status).toBe(204);
	const deleted = await c.feed(room, added.seq);
	expect(deleted.items).toEqual([expect.objectContaining({ uid: item_uid, pictures: [] })]);
	expect(await code(await get(c, uid))).toEqual([404, 'picture_unavailable']);
	expect(readdirSync(folder('items'))).toEqual([]);
});

it('makes a large picture smaller, and never keeps the uploaded bytes', async () => {
	const c = signedInClient(db());
	const { item_uid } = await stockedList(c);
	const uid = id();
	const body = Buffer.concat([testJpeg(2400, 1200), Buffer.from('GPS secret')]);
	expect((await put(c, item_uid, { uid, body })).status).toBe(204);
	const saved = readFileSync(join(folder('items'), `${uid}.jpg`));
	expect(await pictureSize(saved)).toEqual({ width: 1600, height: 800 });
	expect(saved.includes('GPS secret')).toBe(false);
});

it('allows 4 pictures, also when uploads race, and adds a repeated upload once', async () => {
	const c = signedInClient(db());
	const { item_uid } = await stockedList(c);
	const first = await add(c, item_uid);
	expect((await put(c, item_uid, { uid: first })).status).toBe(204);
	const answers = await Promise.all([1, 2, 3, 4].map(() => put(c, item_uid)));
	expect(answers.map(({ status }) => status).sort()).toEqual([204, 204, 204, 409]);
	expect(await code(await put(c, item_uid))).toEqual([409, 'too_many_pictures']);
	expect((await c.feed()).items[0].pictures).toHaveLength(4);
	expect(readdirSync(folder('items'))).toHaveLength(4);
});

it('refuses bodies that are not a small picture', async () => {
	const c = signedInClient(db());
	const { item_uid } = await stockedList(c);
	for (const [body, status] of [
		[new Uint8Array(), 422],
		[Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), 422],
		[new Uint8Array(500_001), 413]
	] as const)
		expect(await code(await put(c, item_uid, { body }))).toEqual([status, 'invalid_request']);
	expect((await put(c, item_uid, { type: 'application/json' })).status).toBe(415);
	expect((await put(c, item_uid, { type: 'image/png' })).status).toBe(415);
	expect((await put(c, item_uid, { uid: 'not-a-uid' })).status).toBe(422);
	expect(await code(await put(c, id()))).toEqual([404, 'item_unavailable']);
	expect(await code(await put(c, 'x'))).toEqual([404, 'item_unavailable']);
	expect((await get(c, 'x')).status).toBe(404);
	expect(readdirSync(folder('items'))).toEqual([]);
	expect((await c.feed()).items[0].pictures).toEqual([]);
});

it('keeps pictures private to the room, and a share link to its own list', async () => {
	const c = signedInClient(db());
	const shared = await stockedList(c);
	const other_list = id(),
		other_item = id();
	await c.submit(op('list.create', { name: 'Other', uid: other_list }));
	await c.submit(op('item.add', { name: 'Bread', uid: other_item, list_uid: other_list }));
	const uid = await add(c, shared.item_uid);
	const hidden = await add(c, other_item);

	const stranger = client();
	expect((await get(stranger, uid)).status).toBe(401);
	expect((await put(stranger, shared.item_uid)).status).toBe(401);
	expect((await stranger.request('DELETE', `${room}/pictures/${uid}`)).status).toBe(401);
	expect((await get(stranger, uid, `/share/${'x'.repeat(43)}`)).status).toBe(401);
	db().exec(`INSERT INTO rooms(name,slug,password_hash,authorization_version)
		SELECT 'Next','next',password_hash,1 FROM rooms WHERE slug='home'`);
	const neighbour = client();
	const { grantRoom } = await import('../test-support/server');
	grantRoom(db(), neighbour, 'next');
	expect((await get(neighbour, uid, '/rooms/next')).status).toBe(404);
	expect((await put(neighbour, shared.item_uid, { scope: '/rooms/next' })).status).toBe(404);
	expect((await neighbour.request('DELETE', `/rooms/next/pictures/${uid}`)).status).toBe(204);
	// A known picture uid cannot be moved to another item.
	expect((await put(c, other_item, { uid })).status).toBe(422);

	const scope = await shareOf(c, shared.list_uid);
	expect((await get(stranger, uid, scope)).status).toBe(200);
	expect((await get(stranger, hidden, scope)).status).toBe(404);
	expect((await put(stranger, other_item, { scope })).status).toBe(404);
	expect((await stranger.request('DELETE', `${scope}/pictures/${hidden}`)).status).toBe(204);
	const fromLink = await add(stranger, shared.item_uid, scope);
	expect((await stranger.feed(scope)).items[0].pictures).toEqual([uid, fromLink]);
	expect((await get(c, hidden)).status).toBe(200);
	expect((await get(c, fromLink)).status).toBe(200);
});

it('gives the pictures back when a delete is undone, and only then', async () => {
	const c = signedInClient(db());
	const target = await stockedList(c);
	const pictures = [await add(c, target.item_uid), await add(c, target.item_uid)];
	await c.submit(op('item.delete', target));
	expect((await get(c, pictures[0])).status).toBe(404);
	const restore = (list_uid: string, uid: string, name = 'Milk') =>
		op('item.restore', {
			list_uid,
			uid,
			name,
			done: false,
			tags: [],
			description: '',
			quantity: 1,
			completed_at: null,
			pictures
		});
	// Another list cannot take them.
	const other = id(),
		thief = id(),
		restored = id();
	await c.submit(op('list.create', { name: 'Other', uid: other }));
	await c.submit(restore(other, thief));
	await c.submit(restore(target.list_uid, restored));
	await c.submit(restore(target.list_uid, id(), 'Copy'));
	const { items } = await c.feed();
	const byUid = Object.fromEntries(
		items.map((item: { uid: string; pictures: string[] }) => [item.uid, item.pictures])
	);
	expect(byUid[thief]).toEqual([]);
	expect(byUid[restored]).toEqual(pictures);
	expect(Object.values(byUid).flat()).toHaveLength(2);
	expect((await get(c, pictures[0])).status).toBe(200);
	await c.submit({ ...restore(target.list_uid, id()), pictures: Array(5).fill(id()) }, 422);
});

it('sweeps files of deleted items after a week, and of deleted lists', async () => {
	const c = signedInClient(db());
	const target = await stockedList(c);
	const kept = await add(c, target.item_uid);
	await c.submit(op('item.add', { name: 'Old', uid: id(), list_uid: target.list_uid }));
	const old = (await c.feed()).items.find((item: { name: string }) => item.name === 'Old').uid;
	const gone = await add(c, old);
	await c.submit(op('item.delete', { list_uid: target.list_uid, item_uid: old }));
	const files = () => readdirSync(folder('items')).sort();
	const age = () => {
		for (const name of files()) utimesSync(join(folder('items'), name), 1, 1);
	};
	const fresh = join(folder('items'), 'upload-in-progress.tmp');
	writeFileSync(fresh, 'x');
	utimesSync(join(folder('items'), `${gone}.jpg`), 1, 1);
	await sweep();
	expect(files()).toHaveLength(3);
	db().exec(
		"UPDATE item_pictures SET detached_at='2026-01-01T00:00:00.000Z' WHERE item_id IS NULL"
	);
	await sweep();
	expect(files()).toEqual([`${kept}.jpg`, 'upload-in-progress.tmp'].sort());
	await c.submit(op('list.delete', { list_uid: target.list_uid }));
	expect(db().prepare('SELECT * FROM item_pictures').all()).toEqual([]);
	age();
	await sweep();
	expect(files()).toEqual([]);
});

it('deletes a picture also when its file cannot be removed', async () => {
	const c = signedInClient(db());
	const { item_uid } = await stockedList(c);
	const uid = await add(c, item_uid);
	const file = join(folder('items'), `${uid}.jpg`);
	rmSync(file);
	mkdirSync(file);
	expect((await c.request('DELETE', `${room}/pictures/${uid}`)).status).toBe(204);
	expect((await c.feed()).items[0].pictures).toEqual([]);
	expect(existsSync(file)).toBe(true);
});

it('says when the storage is full or a file is lost, and leaves no trace of a failed save', async () => {
	const c = signedInClient(db());
	const { item_uid } = await stockedList(c);
	const uid = await add(c, item_uid);
	db().exec('UPDATE item_pictures SET size=299999999');
	expect(await code(await put(c, item_uid))).toEqual([409, 'picture_storage_full']);
	db().exec('UPDATE item_pictures SET size=1');
	db().exec(
		"CREATE TRIGGER fail BEFORE INSERT ON item_pictures BEGIN SELECT RAISE(ABORT,'fail'); END"
	);
	expect((await put(c, item_uid)).status).toBe(503);
	expect(readdirSync(folder('items'))).toEqual([`${uid}.jpg`]);
	db().exec('DROP TRIGGER fail');
	// The file cannot get its name: the row must not stay either.
	const blocked = id();
	mkdirSync(join(folder('items'), `${blocked}.jpg`));
	expect((await put(c, item_uid, { uid: blocked })).status).toBe(503);
	expect((await c.feed()).items[0].pictures).toEqual([uid]);
	rmSync(join(folder('items'), `${uid}.jpg`));
	expect((await get(c, uid)).status).toBe(404);
	rmSync(folder('items'), { recursive: true });
	expect((await put(c, item_uid)).status).toBe(503);
});

const linkOf = (c: Client, item: string, url: string, scope = room) =>
	c.request('GET', `${scope}/items/${item}/link-picture?url=${encodeURIComponent(url)}`);
async function noted(c: Client, description: string) {
	const target = await stockedList(c);
	await c.submit(
		op('item.edit', { base_seq: Number.MAX_SAFE_INTEGER, ...target, name: 'Milk', description })
	);
	return target;
}

it('saves a small copy of a link picture once, for everyone who can see the note', async () => {
	const url = 'https://shop.test/milk?a=1&b=2';
	const c = signedInClient(db());
	const { item_uid, list_uid } = await noted(c, `Buy ${url}.`);
	fetchLinkImage.mockResolvedValue(testJpeg(1200, 600));
	const answers = await Promise.all([linkOf(c, item_uid, url), linkOf(c, item_uid, url)]);
	expect(answers.map(({ status }) => status)).toEqual([200, 200]);
	expect(await pictureSize(new Uint8Array(await answers[0].arrayBuffer()))).toEqual({
		width: 800,
		height: 400
	});
	expect((await linkOf(client(), item_uid, url, await shareOf(c, list_uid))).status).toBe(200);
	expect(fetchLinkImage.mock.calls).toEqual([[url]]);
	expect(readdirSync(folder('links'))).toHaveLength(1);

	// A lost file is fetched again.
	rmSync(join(folder('links'), readdirSync(folder('links'))[0]));
	expect((await linkOf(c, item_uid, url)).status).toBe(200);
	expect(fetchLinkImage).toHaveBeenCalledTimes(2);

	// Without the note, the copy goes.
	await c.submit(
		op('item.edit', {
			base_seq: Number.MAX_SAFE_INTEGER,
			list_uid,
			item_uid,
			name: 'Milk',
			description: ''
		})
	);
	const file = join(folder('links'), readdirSync(folder('links'))[0]);
	utimesSync(file, 1, 1);
	await sweep();
	expect(existsSync(file)).toBe(false);
	expect(db().prepare('SELECT * FROM link_pictures').all()).toEqual([]);
});

it('never fetches for a stranger, or an address that is not in the note', async () => {
	const c = signedInClient(db());
	const { item_uid } = await noted(c, 'https://shop.test/milk');
	expect((await linkOf(client(), item_uid, 'https://shop.test/milk')).status).toBe(401);
	expect(await code(await linkOf(c, item_uid, 'https://shop.test/'))).toEqual([
		404,
		'picture_unavailable'
	]);
	expect((await c.request('GET', `${room}/items/${item_uid}/link-picture`)).status).toBe(404);
	expect(fetchLinkImage).not.toHaveBeenCalled();
});

it('remembers for a day that a link has no picture', async () => {
	const url = 'https://shop.test/milk';
	const c = signedInClient(db());
	const { item_uid } = await noted(c, url);
	expect((await linkOf(c, item_uid, url)).status).toBe(204);
	expect((await linkOf(c, item_uid, url)).status).toBe(204);
	expect(fetchLinkImage).toHaveBeenCalledTimes(1);
	db().exec("UPDATE link_pictures SET checked_at='2026-01-01T00:00:00.000Z'");
	fetchLinkImage.mockResolvedValue(Buffer.from('not a picture'));
	expect((await linkOf(c, item_uid, url)).status).toBe(204);
	expect(fetchLinkImage).toHaveBeenCalledTimes(2);
	// A full storage shows a plain link and is tried again later.
	db().exec("UPDATE link_pictures SET checked_at='2026-01-01T00:00:00.000Z'");
	const picture = await add(c, item_uid);
	db().prepare('UPDATE item_pictures SET size=299999999 WHERE uid=?').run(picture);
	fetchLinkImage.mockResolvedValue(jpeg);
	expect((await linkOf(c, item_uid, url)).status).toBe(204);
	expect(readdirSync(folder('links'))).toEqual([]);
});

it('fetches at most six links at the same time', async () => {
	const urls = Array.from({ length: 7 }, (_, n) => `https://shop.test/${n}`);
	const c = signedInClient(db());
	const { item_uid } = await noted(c, urls.join(' '));
	const { promise, resolve } = Promise.withResolvers<null>();
	fetchLinkImage.mockReturnValue(promise);
	const running = urls.slice(0, 6).map((url) => linkOf(c, item_uid, url));
	await vi.waitFor(() => expect(fetchLinkImage).toHaveBeenCalledTimes(6));
	expect((await linkOf(c, item_uid, urls[6])).status).toBe(204);
	expect(fetchLinkImage).toHaveBeenCalledTimes(6);
	resolve(null);
	await Promise.all(running);
});

it('starts and sweeps with an unreadable folder instead of stopping the app', async () => {
	const { runtime } = await import('./runtime');
	const { maintainPictures } = await import('./pictures');
	mkdirSync(join(folder('items'), 'a-folder'), { recursive: true });
	utimesSync(join(folder('items'), 'a-folder'), 1, 1);
	await runtime.runPromise(Effect.scoped(maintainPictures));
	expect(readdirSync(folder('items'))).toEqual(['a-folder']);
});

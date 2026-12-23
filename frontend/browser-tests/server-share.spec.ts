/** Share routes over HTTP. Tests use Bun and disposable SQLite data. */
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from './support/fixtures';
import {
	addItem,
	answer,
	apply,
	assertError,
	assertHeaders,
	clientFor,
	copyDb,
	createList,
	feed,
	member,
	op,
	sessionPath,
	shareLinkPath,
	sharePath,
	signIn,
	storage
} from './support/room-api';
import { TestServer } from './support/server';

function createOtherRoom(server: TestServer): string {
	{
		using db = storage(server);
		db.execute(
			"INSERT INTO rooms (name, slug, password_hash) SELECT 'Private room', 'other', password_hash FROM rooms WHERE slug = ?",
			[server.roomSlug]
		);
	}
	return '/api/v1/rooms/other';
}

test(
	'feed exposes one list and only current room navigation',
	{ tag: '@own-server' },
	async ({ server }) => {
		// ShareLink fields, ReadSharedList and PublicList actor and scoping.
		const slug = server.roomSlug;
		const room = `/api/v1/rooms/${slug}`;
		const owner = await member(server);
		const visitor = clientFor(server.url);
		const other = createOtherRoom(server);
		const sharedUid = (await createList(owner, room, 'Visible')).result.list_uid;
		const hiddenUid = (await createList(owner, room, 'Hidden')).result.list_uid;
		await addItem(owner, room, hiddenUid, 'hidden item');
		const item = await addItem(owner, room, sharedUid, 'visible item');
		const share = await sharePath(owner, room, sharedUid);
		const publicFeed = await feed(visitor, share, 0);
		expect(publicFeed.full).toBe(true);
		expect(publicFeed.room).toBeNull();
		expect(publicFeed.deletions).toEqual([]);
		expect(publicFeed.lists).toEqual([
			expect.objectContaining({ uid: sharedUid, slug: '', name: 'Visible' })
		]);
		expect(publicFeed.items).toEqual([expect.objectContaining({ uid: item, list_uid: sharedUid })]);
		const response = await visitor.get(`${share}/changes?since=0`);
		expect(response.headers).not.toHaveProperty('set-cookie');
		expect(response.text).not.toContain(slug);
		expect(response.text).not.toContain('"Home"');
		assertError(await visitor.get(`${room}/changes?since=0`), 401, 'not_authenticated');

		expect((await signIn(visitor, 'other', server.password)).status).toBe(200);
		expect(await feed(visitor, share, 2n ** 63n - 1n)).toEqual(publicFeed);
		const foreignList = (await createList(visitor, other)).result.list_uid;
		assertError(await owner.get(shareLinkPath(room, foreignList)), 404, 'list_unavailable');

		const memberFeed = await feed(owner, share, publicFeed.seq);
		expect(memberFeed).toEqual({ ...publicFeed, ...{ room: { slug: slug, name: 'Home' } } });
		const cookie = owner.cookieHeader;
		const changed = await owner.post(`${room}/password`, {
			json: { current_password: server.password, new_password: 'new test password' }
		});
		expect(changed.status, changed.text).toBe(200);
		expect(await sharePath(owner, room, sharedUid)).toEqual(share);
		const stale = await visitor.get(`${share}/changes?since=0`, { headers: { Cookie: cookie } });
		expect(stale.json()).toEqual(publicFeed);
		for (const method of ['GET', 'POST']) {
			const body = method === 'POST' ? { json: {} } : {};
			assertError(
				await visitor.request(method, shareLinkPath(room, sharedUid), {
					headers: { Cookie: cookie },
					...body
				}),
				401,
				'not_authenticated'
			);
		}

		for (const invalid of ['', '?since=', '?since=-1', '?since=1.5', `?since=${2n ** 63n}`]) {
			assertError(await visitor.get(`${share}/changes${invalid}`), 422, 'invalid_request');
		}
		for (const bad of ['short', 'A'.repeat(43)]) {
			assertError(
				await visitor.get(`/api/v1/share/${bad}/changes?since=0`),
				401,
				'share_unavailable'
			);
		}
	}
);

test('room link controls and rotation', { tag: '@own-server' }, async ({ server }) => {
	// ReadCurrentLink, RotateLink, RoomShareControls and revocation before replay.
	const room = `/api/v1/rooms/${server.roomSlug}`;
	const owner = await member(server);
	const visitor = clientFor(server.url);
	const other = createOtherRoom(server);
	const listUid = (await createList(owner, room)).result.list_uid;
	const link = shareLinkPath(room, listUid);
	const old = await sharePath(owner, room, listUid);
	expect(await sharePath(owner, room, listUid.replaceAll('-', ''))).toEqual(old);
	expect(
		(await visitor.post('/api/v1/admin/session', { json: { password: server.password } })).status
	).toBe(200);
	assertError(await visitor.get(link), 401, 'not_authenticated');
	assertError(await visitor.post(link, { json: {} }), 401, 'not_authenticated');
	expect((await signIn(visitor, 'other', server.password)).status).toBe(200);
	assertError(await visitor.get(link), 401, 'not_authenticated');
	assertError(await visitor.post(link, { json: {} }), 401, 'not_authenticated');
	const foreignScope = shareLinkPath(other, listUid);
	assertError(await visitor.get(foreignScope), 404, 'list_unavailable');
	assertError(await visitor.post(foreignScope, { json: {} }), 404, 'list_unavailable');
	assertError(await owner.get(shareLinkPath(room, 'bad-uuid')), 404, 'list_unavailable');
	assertError(await owner.post(link, { json: { extra: true } }), 422, 'invalid_request');
	assertError(
		await owner.post(link, { json: {}, headers: { Origin: 'https://elsewhere.test' } }),
		403,
		'forbidden_origin'
	);
	expect(await sharePath(owner, room, listUid)).toEqual(old);

	const write = op('item.add', { list_uid: listUid, name: 'one item' });
	const saved = await answer(visitor, `${old}/ops`, write);
	expect(saved.status).toBe('applied');
	let before = await feed(visitor, old, 0);
	const stored = server.query('SELECT * FROM processed_ops ORDER BY op_id');
	const tokens = new Set([old]);
	let current = old;
	for (let index = 0; index < 2; index += 1) {
		const response = await owner.post(link, { json: {} });
		expect(response.status, response.text).toBe(200);
		assertHeaders(response);
		expect(Object.keys(response.json())).toEqual(['token']);
		const token = response.json().token;
		expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
		assertError(await visitor.get(`${current}/changes?since=0`), 401, 'share_unavailable');
		assertError(await visitor.post(`${current}/ops`, { json: write }), 401, 'share_unavailable');
		assertError(
			await visitor.post(`${current}/ops`, {
				json: op('item.add', { list_uid: listUid, name: 'revoked' })
			}),
			401,
			'share_unavailable'
		);
		current = await sharePath(owner, room, listUid);
		expect(current).toBe(`/api/v1/share/${token}`);
		expect(tokens).not.toContain(current);
		tokens.add(current);
		const after = await feed(visitor, current, 0);
		expect(after.seq).toBeGreaterThan(before.seq);
		expect(after.lists).toEqual([{ ...before.lists[0], ...{ changed_seq: after.seq } }]);
		expect(after).toEqual({ ...before, ...{ seq: after.seq, lists: after.lists } });
		before = after;
		expect(await answer(visitor, `${current}/ops`, write)).toEqual(saved);
		expect((await owner.get(sessionPath(server.roomSlug))).status).toBe(200);
	}
	expect(server.query('SELECT * FROM processed_ops ORDER BY op_id')).toEqual(stored);
	expect(server.query('SELECT name FROM items')).toEqual([['one item']]);
});

test(
	'share cursor ignores other lists and keeps deletion floor',
	{ tag: '@own-server' },
	async ({ server }) => {
		const room = `/api/v1/rooms/${server.roomSlug}`;
		const owner = await member(server);
		const visitor = clientFor(server.url);
		const listUid = (await createList(owner, room)).result.list_uid;
		const otherUid = (await createList(owner, room, 'Other')).result.list_uid;
		const share = await sharePath(owner, room, listUid);
		const original = await feed(visitor, share, 0);
		const added = await apply(visitor, share, 'item.add', { list_uid: listUid, name: 'Milk' });
		const addedFeed = await feed(visitor, share, 0);
		expect(original.seq).toBeLessThan(added.seq);
		expect(added.seq).toEqual(addedFeed.seq);
		const itemUid = added.result.item_uid;
		const [item] = addedFeed.items;
		const deleted = await apply(visitor, share, 'item.delete', {
			list_uid: listUid,
			item_uid: itemUid
		});
		const cursor = deleted.seq;
		expect(cursor).toBeGreaterThan(added.seq);
		const result = await feed(visitor, share, 0);
		expect(result.seq).toEqual(cursor);
		expect(result.items).toEqual([]);
		expect(result.deletions).toEqual([]);
		const otherItem = await addItem(owner, room, otherUid, 'other item');
		await apply(owner, room, 'item.delete', { list_uid: otherUid, item_uid: otherItem });
		expect((await feed(owner, room, 0)).seq).toBeGreaterThan(cursor);
		expect(await feed(visitor, share, 2n ** 63n - 1n)).toEqual(result);
		await server.stop();
		{
			using db = storage(server);
			db.execute("UPDATE deletions SET created_at = '2000-01-01' WHERE uid = ?", [itemUid]);
		}
		await server.start();
		expect(server.query('SELECT uid FROM deletions')).toEqual([[otherItem]]);
		expect(server.query('SELECT list_uid, changed_seq FROM share_seq_floors')).toEqual([
			[listUid, cursor]
		]);
		expect(await feed(visitor, share, cursor)).toEqual(result);
		// A new refusal after pruning still carries the feed cursor.
		const refused = await answer(
			visitor,
			`${share}/ops`,
			op('item.add', { list_uid: listUid, name: ' ' })
		);
		expect(refused.code).toBe('invalid_name');
		expect(refused.seq).toEqual(cursor);
		const undo = op('item.restore', {
			list_uid: listUid,
			...Object.fromEntries(
				[
					'name',
					'description',
					'done',
					'quantity',
					'tags',
					'completed_at',
					'add_count',
					'added_at'
				].map((field) => [field, item[field]])
			)
		});
		const restored = await answer(visitor, `${share}/ops`, undo);
		expect(restored.status).toBe('applied');
		expect(restored.seq).toBeGreaterThan(cursor);
		const restoredUid = restored.result.item_uid;
		expect(restoredUid).not.toEqual(itemUid);
		expect((await feed(visitor, share, 0)).items).toEqual([
			{ ...item, ...{ uid: restoredUid, changed_seq: restored.seq } }
		]);
		expect(await answer(visitor, `${share}/ops`, undo)).toEqual(restored);
	}
);

test(
	'existing token works but legacy answer does not replay',
	{ tag: '@own-server' },
	async ({ tmpPath }) => {
		// Older releases stored bare 64-character hashes.
		for (const name of ['original', 'bun']) {
			mkdirSync(path.join(tmpPath, name));
		}
		const reference = await TestServer.create(path.join(tmpPath, 'original'));
		const bun = await TestServer.create(path.join(tmpPath, 'bun'));
		try {
			await reference.start();
			const room = `/api/v1/rooms/${reference.roomSlug}`;
			const owner = await member(reference);
			const listUid = (await createList(owner, room)).result.list_uid;
			const itemUid = await addItem(owner, room, listUid, 'Existing');
			const share = await sharePath(owner, room, listUid);
			const legacy = op('item.quantity_delta', { list_uid: listUid, item_uid: itemUid, delta: 4 });
			expect((await answer(owner, `${room}/ops`, legacy)).status).toBe('applied');
			await copyDb(reference, bun);
			{
				using db = storage(bun);
				db.execute('UPDATE processed_ops SET request_hash=substr(request_hash,-64)');
			}
			await bun.start();
			const bunOwner = await member(bun);
			const visitor = clientFor(bun.url);
			expect(await sharePath(bunOwner, room, listUid)).toEqual(share);
			const [savedItem] = (await feed(visitor, share, 0)).items;
			expect([savedItem.uid, savedItem.name, savedItem.quantity]).toEqual([itemUid, 'Existing', 5]);
			const query = 'SELECT request_hash, response_json FROM processed_ops WHERE op_id = ?';
			const stored = bun.query(query, [legacy.op_id]);
			expect(stored[0][0]).toMatch(/^[0-9a-f]{64}$/);
			assertError(await visitor.post(`${share}/ops`, { json: legacy }), 409, 'op_id_reused');
			expect(bun.query(query, [legacy.op_id])).toEqual(stored);
			expect(bun.query('SELECT quantity FROM items')).toEqual([[5]]);
		} finally {
			await bun.stop();
			await reference.stop();
		}
	}
);

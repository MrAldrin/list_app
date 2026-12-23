import { expect, it } from 'vitest';
import {
	client,
	id,
	signedInClient,
	op,
	password,
	room,
	serverDatabase,
	stockedList
} from '../test-support/server';

const db = serverDatabase();
async function sharedList() {
	const owner = signedInClient(db()),
		visitor = client();
	const target = await stockedList(owner);
	const sibling = id();
	await owner.submit(op('list.create', { uid: sibling, name: 'Sibling' }));
	const link = (uid: string) => `${room}/lists/${uid}/share-link`;
	const share = async (uid: string) => '/share/' + (await owner.json('GET', link(uid))).token;
	const path = await share(target.list_uid),
		other = await share(sibling);
	const send = (body: unknown, status = 200) => visitor.submit(body, status, path);
	return { owner, visitor, target, sibling, path, other, send, link: link(target.list_uid) };
}

it('replays both directions only for a matching room and list; never discloses answers to another link', async () => {
	const { owner, visitor, target, path, other, send } = await sharedList();
	db().exec(
		"INSERT INTO rooms(name,slug,password_hash) SELECT 'Other','other',password_hash FROM rooms"
	);
	const outsider = client(),
		second = '/rooms/other';
	await outsider.json('POST', second + '/session', { password });
	const uid = id();
	await outsider.submit(op('list.create', { name: 'Shop', uid }), 200, second);
	const foreign =
		'/share/' + (await outsider.json('GET', second + '/lists/' + uid + '/share-link')).token;
	const roomFirst = op('item.quantity_delta', { ...target, delta: 2 }),
		shareFirst = op('item.quantity_delta', { ...target, delta: 3 });
	const a = await owner.submit(roomFirst),
		b = await send(shareFirst);
	expect([a.status, b.status]).toEqual(['applied', 'applied']);
	expect(await send(Object.fromEntries(Object.entries(roomFirst).reverse()))).toEqual(a);
	expect(await owner.submit(shareFirst)).toEqual(b);
	expect(await send(shareFirst)).toEqual(b);
	expect((await send({ ...shareFirst, delta: 4 }, 409)).error.code).toBe('op_id_reused');
	for (const scope of [other, foreign])
		for (const body of [roomFirst, shareFirst])
			expect((await visitor.submit(body, 409, scope)).error.code).toBe('op_id_reused');
	expect((await outsider.submit(shareFirst, 409, second)).error.code).toBe('op_id_reused');
	expect(db().prepare('SELECT quantity FROM items WHERE uid=?').get(target.item_uid)).toEqual({
		quantity: 6
	});
	expect((await visitor.feed(path)).items[0].quantity).toBe(6);
});
it('stores out-of-scope refusals without making them replayable via a share', async () => {
	const { owner, visitor, target, sibling, path, send } = await sharedList();
	const before = await visitor.feed(path);
	for (const list_uid of [id(), sibling, target.list_uid]) {
		const inScope = list_uid === target.list_uid;
		const body = op('item.quantity_delta', { list_uid, item_uid: id(), delta: 1 });
		const first = await send(body);
		expect(first).toMatchObject({
			status: 'rejected',
			seq: before.seq,
			code: inScope ? 'item_not_found' : 'list_unavailable'
		});
		const saved = () =>
			db()
				.prepare('SELECT request_hash,response_json FROM processed_ops WHERE op_id=?')
				.get(body.op_id)!;
		const stored = saved();
		expect(String(stored.request_hash).split(':')[1]).toBe(inScope ? target.list_uid : '-');
		expect(JSON.parse(String(stored.response_json))).toEqual(first);
		if (inScope) {
			expect(await send(body)).toEqual(first);
			expect(await owner.submit(body)).toEqual(first);
		} else expect((await send(body, 409)).error.code).toBe('op_id_reused');
		expect(saved()).toEqual(stored);
		expect(await visitor.feed(path)).toEqual(before);
	}
});
it('checks scope before a colliding UID, without reserving IDs for invalid in-scope requests', async () => {
	const { owner, target, sibling, send } = await sharedList();
	const uid = id();
	await owner.submit(op('item.add', { list_uid: sibling, uid, name: 'Existing' }));
	const outside = op('item.add', { list_uid: sibling, uid, name: 'New' });
	expect(await send(outside)).toMatchObject({ status: 'rejected', code: 'list_unavailable' });
	expect((await send(outside, 409)).error.code).toBe('op_id_reused');
	const inside = op('item.add', { list_uid: target.list_uid, uid, name: 'New' });
	expect((await send(inside, 422)).error.code).toBe('invalid_request');
	expect(
		db().prepare('SELECT 1 FROM processed_ops WHERE op_id=?').get(inside.op_id)
	).toBeUndefined();
	expect(db().prepare('SELECT name FROM items ORDER BY id').all()).toEqual([
		{ name: 'Milk' },
		{ name: 'Existing' }
	]);
});
it('rejects privileged operations, cross-origin, invalid media and short tokens without consuming IDs', async () => {
	const {
		visitor,
		target: { list_uid },
		path,
		send
	} = await sharedList();
	const safe = op('item.add', { list_uid, name: 'Bread' });
	const stored = () => db().prepare('SELECT * FROM processed_ops ORDER BY op_id').all();
	const before = stored();
	for (const body of [
		op('room.rename', { name: 'Private' }),
		op('list.create', { name: 'Private' }),
		op('list.rename', { list_uid, name: 'Private', base_seq: 0 }),
		op('list.delete', { list_uid }),
		{ ...safe, extra: true }
	])
		expect((await send(body, 422)).error.code).toBe('invalid_request');
	for (const [headers, status, code] of [
		[{ origin: 'https://elsewhere.test' }, 403, 'forbidden_origin'],
		[{ 'content-type': 'text/plain' }, 415, 'invalid_request']
	] as const) {
		const response = await visitor.request('POST', path + '/ops', safe, headers);
		expect(response.status).toBe(status);
		expect((await response.json()).error.code).toBe(code);
	}
	// A forbidden operation must not reveal whether a link is current.
	expect(
		(await visitor.submit(op('list.delete', { list_uid }), 422, '/share/short')).error.code
	).toBe('invalid_request');
	expect((await visitor.submit(safe, 401, '/share/short')).error.code).toBe('share_unavailable');
	expect(stored()).toEqual(before);
	expect((await send(safe)).status).toBe('applied');
});
it.each(['list', 'room'])('checks revocation before replay after %s deletion', async (deletion) => {
	const {
		owner,
		visitor,
		target: { list_uid },
		link,
		path,
		send
	} = await sharedList();
	const body = op('item.add', { list_uid, name: 'gone' });
	expect((await send(body)).status).toBe('applied');
	if (deletion === 'list') {
		await owner.submit(op('list.delete', { list_uid }));
		expect((await owner.json('GET', link, undefined, 404)).error.code).toBe('list_unavailable');
	} else await owner.json('DELETE', room, { password }, 204);
	expect((await visitor.json('GET', path + '/changes?since=0', undefined, 401)).error.code).toBe(
		'share_unavailable'
	);
	expect((await send(body, 401)).error.code).toBe('share_unavailable');
	expect(db().prepare('SELECT * FROM items').all()).toEqual([]);
});
it('only shares one anonymous snapshot; rotation rejects old retries but does not lose the saved answer', async () => {
	const { owner, visitor, target, link, path, send } = await sharedList();
	const before = await visitor.feed(path);
	expect(before).toMatchObject({
		room: null,
		full: true,
		lists: [{ uid: target.list_uid, slug: '' }],
		items: [{ uid: target.item_uid }],
		deletions: []
	});
	expect(JSON.stringify(before)).not.toContain('Home');
	expect(await owner.feed(path)).toEqual({ ...before, room: { name: 'Home', slug: 'home' } });
	await owner.submit(op('list.create', { name: 'Unrelated' }));
	expect(await visitor.feed(path, before.seq)).toEqual(before);
	const body = op('item.quantity_delta', { ...target, delta: 2 });
	const saved = await send(body);
	const { token } = await owner.json('POST', link, {});
	expect('/share/' + token).not.toBe(path);
	expect((await send(body, 401)).error.code).toBe('share_unavailable');
	expect(await visitor.submit(body, 200, '/share/' + token)).toEqual(saved);
});
it('scopes share tag, color and visibility changes and returns the share cursor', async () => {
	const {
		owner,
		visitor,
		target: { list_uid, item_uid },
		sibling,
		path,
		other,
		send
	} = await sharedList();
	const tag = op('list.tag_add', { list_uid, tag: 'Fresh' });
	const tagged = await send(tag);
	expect(tagged.status).toBe('applied');
	expect(await owner.submit(tag)).toEqual(tagged);
	expect((await visitor.submit(tag, 409, other)).error.code).toBe('op_id_reused');
	expect(await send(op('list.tag_add', { list_uid: sibling, tag: 'Hidden' }))).toMatchObject({
		status: 'rejected',
		code: 'list_unavailable'
	});
	expect((await visitor.feed(other)).lists[0].tags).toEqual([]);
	const settings = { mode: 'single', show_on_items: false, only_item_tags: true };
	for (const body of [
		op('list.tag_settings', { list_uid, ...settings }),
		op('item.toggle_tag', { list_uid, item_uid, tag: 'Fresh', active: true }),
		op('list.tag_color', { list_uid, tag: 'Fresh', color: 2 }),
		op('list.tag_rename', { list_uid, tag: 'Fresh', new_tag: 'Produce' }),
		op('list.visibility', { list_uid, mode: 'recent', recent_count: 3 })
	]) {
		const saved = await send(body);
		expect(saved.status).toBe('applied');
		expect(saved.seq).toBe((await visitor.feed(path)).seq);
	}
	expect(await visitor.feed(path)).toMatchObject({
		lists: [
			{
				tags: ['Produce'],
				tag_settings: { ...settings, colors: { Produce: 2 } },
				hide_done: { mode: 'recent', recent_count: 3 }
			}
		],
		items: [{ tags: ['Produce'] }]
	});
	const removed = await send(op('list.tag_remove', { list_uid, tag: 'Produce' }));
	expect(removed.status).toBe('applied');
	expect(await visitor.feed(path)).toMatchObject({
		seq: removed.seq,
		lists: [{ tags: [] }],
		items: [{ tags: [] }]
	});
});
it('never sends the items of another list or lets a damaged link address reach a list', async () => {
	const { owner, visitor, target, sibling, path } = await sharedList();
	await owner.submit(op('item.add', { list_uid: sibling, name: 'Private' }));
	const { items } = await visitor.feed(path);
	expect(items.map((item: { uid: string }) => item.uid)).toEqual([target.item_uid]);
	for (const uid of ['bad', id()])
		expect(
			(await owner.json('GET', `${room}/lists/${uid}/share-link`, undefined, 404)).error.code
		).toBe('list_unavailable');
});
it('tells open pages about new changes only, through the room and the share link', async () => {
	const { owner, visitor, target, path, link, send } = await sharedList();
	const open = async (c: typeof owner, scope: string) => {
		const reader = (await c.request('GET', scope + '/events')).body!.getReader();
		const next = async () => new TextDecoder().decode((await reader.read()).value);
		const seq = async () => JSON.parse((await next()).split('data: ')[1]).seq;
		return { next, seq, close: () => reader.cancel() };
	};
	const inRoom = await open(owner, room),
		inShare = await open(visitor, path);
	try {
		const initial = await Promise.all([inRoom.seq(), inShare.seq()]);
		expect(initial).toEqual([(await owner.feed()).seq, (await visitor.feed(path)).seq]);
		// Creating the sibling list advanced only the room cursor.
		expect(initial[0]).toBeGreaterThan(initial[1]);
		const body = op('item.quantity_delta', { ...target, delta: 1 });
		const first = await owner.submit(body);
		expect(await Promise.all([inRoom.seq(), inShare.seq()])).toEqual([first.seq, first.seq]);
		const second = await send(op('item.quantity_delta', { ...target, delta: 1 }));
		expect(await Promise.all([inRoom.seq(), inShare.seq()])).toEqual([second.seq, second.seq]);
		await owner.json('POST', link, {});
		expect(await inShare.next()).toBe('event: revoked\ndata: {}\n\n');
		// Rotation updates the list and advances the room cursor before sign-out.
		expect(await inRoom.seq()).toBe((await owner.feed()).seq);
		await owner.json('DELETE', room + '/session', undefined, 204);
		expect(await inRoom.next()).toBe('event: revoked\ndata: {}\n\n');
		expect(await inRoom.next()).toBe('');
		expect(await inShare.next()).toBe('');
	} finally {
		await Promise.all([inRoom.close(), inShare.close()]);
	}
});

import { expect, it } from 'vitest';
import {
	client,
	id,
	signedInClient,
	op,
	room,
	serverDatabase,
	session
} from '../test-support/server';

const db = serverDatabase();
const empty = { lists: [], items: [], deletions: [] };

it('sends ordered row deltas, not snapshots, then recovers a cursor ahead of the server', async () => {
	const c = signedInClient(db());
	expect(await c.feed()).toEqual({
		...empty,
		full: true,
		room: { name: 'Home', slug: 'home' },
		seq: 0
	});
	const list_uid = id(),
		milk = id(),
		bread = id();
	const created = await c.submit(op('list.create', { name: 'Shop', uid: list_uid }));
	const first = await c.submit(op('item.add', { list_uid, uid: milk, name: 'milk' }));
	const second = await c.submit(op('item.add', { list_uid, uid: bread, name: 'bread' }));
	const delta = await c.feed(room, created.seq);
	expect(delta).toMatchObject({
		seq: second.seq,
		full: false,
		lists: [],
		deletions: [],
		items: [
			{ uid: milk, changed_seq: first.seq },
			{ uid: bread, changed_seq: second.seq }
		]
	});
	expect(first.seq).toBeLessThan(second.seq);
	const full = await c.feed();
	expect(full).toMatchObject({
		seq: second.seq,
		full: true,
		lists: [{ uid: list_uid }],
		deletions: []
	});
	expect(full.items).toEqual(delta.items);
	const renamed = await c.submit(op('room.rename', { name: 'Pantry' }));
	expect(await c.feed(room, second.seq)).toEqual({
		...empty,
		full: false,
		room: { slug: 'home', name: 'Pantry' },
		seq: renamed.seq
	});
	const changed = await c.submit(
		op('list.rename', { list_uid, name: 'Groceries', base_seq: created.seq })
	);
	expect(await c.feed(room, renamed.seq)).toMatchObject({
		seq: changed.seq,
		full: false,
		items: [],
		deletions: [],
		lists: [{ uid: list_uid, name: 'Groceries', changed_seq: changed.seq }]
	});
	const removed = await c.submit(op('item.delete', { list_uid, item_uid: milk }));
	expect((await c.feed(room, changed.seq)).deletions).toEqual([{ kind: 'item', uid: milk }]);
	const body = op('list.delete', { list_uid });
	const deleted = await c.submit(body);
	expect(await c.submit(body)).toEqual(deleted);
	expect(await c.feed(room, removed.seq)).toMatchObject({
		seq: deleted.seq,
		full: false,
		items: [],
		lists: [],
		deletions: [
			{ kind: 'item', uid: bread },
			{ kind: 'list', uid: list_uid }
		]
	});
	expect((await c.feed(room, deleted.seq)).deletions).toEqual([]);
	const recovered = await c.feed(room, deleted.seq + 1);
	expect(recovered).toEqual(await c.feed());
	expect(recovered).toEqual(await c.json('GET', room + '/changes?since=9223372036854775807'));
	expect(recovered).toMatchObject({ ...empty, seq: deleted.seq, full: true });
});
it('rejects invalid cursors and never reveals whether a private room exists, even after cookie replay', async () => {
	const c = signedInClient(db()),
		stranger = client();
	const path = room + '/changes?since=0';
	const denied = await stranger.json('GET', path, undefined, 401);
	expect(denied.error.code).toBe('not_authenticated');
	for (const query of [
		'',
		'?since=',
		'?since=-1',
		'?since=no',
		'?since=1.5',
		'?since=9223372036854775808'
	])
		expect((await c.json('GET', room + '/changes' + query, undefined, 422)).error.code).toBe(
			'invalid_request'
		);
	db().exec(
		"INSERT INTO rooms(name,slug,password_hash) SELECT 'Other','other',password_hash FROM rooms; INSERT INTO lists(name,slug,room_id,share_token) VALUES ('Private','private',2,'test-only')"
	);
	expect((await c.feed()).lists).toEqual([]);
	for (const slug of ['other', 'missing'])
		expect(await c.json('GET', `/rooms/${slug}/changes?since=0`, undefined, 401)).toEqual(denied);
	for (const [key, value] of c.jar) stranger.jar.set(key, value);
	await c.json('DELETE', session, undefined, 204);
	expect(await stranger.json('GET', path, undefined, 401)).toEqual(denied);
});
it('pins Unicode keys and compares the exact fields sent, including explicit nulls', async () => {
	// obligation: rule-success.FirstOp
	// obligation: rule-entity-creation.FirstOp.1
	const c = signedInClient(db()),
		list_uid = id();
	await c.submit(op('list.create', { uid: list_uid, name: 'Straße' }));
	expect((await c.submit(op('list.create', { name: 'STRASSE' }))).result.created).toBe(false);
	const added = await c.submit(op('item.add', { list_uid, name: '\u0085\u1c89ΟΣ\u0301\u001f' }));
	expect(db().prepare('SELECT name_key FROM items').get()).toEqual({ name_key: '\u1c89ος\u0301' });
	const target = { list_uid, item_uid: added.result.item_uid };
	const fields = { ...target, name: 'Rice', description: '', base_seq: added.result.changed_seq };
	const edit = op('item.edit', fields);
	await c.submit({ ...edit, base_seq: -1 }, 422);
	expect(
		(await c.request('POST', room + '/ops', edit, { origin: 'https://elsewhere.test' })).status
	).toBe(403);
	expect(db().prepare('SELECT 1 FROM processed_ops WHERE op_id=?').get(edit.op_id)).toBeUndefined();
	let saved = await c.submit(edit);
	expect(saved.status).toBe('applied');
	expect(await c.submit(Object.fromEntries(Object.entries(edit).reverse()))).toEqual(saved);
	for (const field of ['date', 'due_time', 'due_timezone', 'quantity'])
		expect((await c.submit({ ...edit, [field]: null }, 409)).error.code).toBe('op_id_reused');
	expect(db().prepare('SELECT changed_seq FROM items').get()).toEqual({
		changed_seq: saved.result.changed_seq
	});
	for (const [date, instant] of [
		['2026-03-29', '2026-03-29T01:00:00.000Z'],
		['2026-10-25', '2026-10-25T00:15:00.000Z']
	]) {
		saved = await c.submit(
			op('item.edit', {
				...fields,
				base_seq: saved.seq,
				date,
				due_time: '02:15',
				due_timezone: 'Europe/Oslo'
			})
		);
		expect(saved.status).toBe('applied');
		expect(db().prepare('SELECT due_at FROM items').get()).toEqual({ due_at: instant });
	}
	const bad = op('item.edit', {
		...fields,
		base_seq: saved.seq,
		name: 'Broken',
		due_timezone: 'Unknown/Zone'
	});
	const rejection = await c.submit(bad);
	expect(rejection.code).toBe('time_zone_unavailable');
	expect(await c.submit(bad)).toEqual(rejection);
	expect(db().prepare('SELECT name,changed_seq FROM items').get()).toEqual({
		name: 'Rice',
		changed_seq: saved.seq
	});
	const checked = await c.submit(op('item.set_done', { ...target, done: true }));
	expect((await c.submit(op('item.set_done', { ...target, done: true, base_seq: 0 }))).seq).toBe(
		checked.seq
	);
	expect((await c.submit(op('item.add', { list_uid, name: 'rICE' }))).result.outcome).toBe(
		'restored'
	);
	const duplicate = op('item.add', { list_uid, name: 'rice' });
	const refused = await c.submit(duplicate);
	expect(refused).toMatchObject({ code: 'duplicate_active', item_uid: target.item_uid });
	const deleted = await c.submit(op('item.delete', target));
	expect(deleted.status).toBe('applied');
	expect((await c.submit(op('item.delete', target))).seq).toBe(deleted.seq);
	expect(await c.submit(duplicate)).toEqual(refused);
	const restored = await c.submit(
		op('item.restore', {
			list_uid,
			name: 'Rice',
			description: '',
			quantity: 2,
			done: false,
			tags: [],
			completed_at: null,
			add_count: 2,
			added_at: '2026-01-01T10:00:00Z'
		})
	);
	expect(restored.result.item_uid).not.toBe(target.item_uid);
	expect(db().prepare('select add_count,added_at from items').get()).toEqual({
		add_count: 2,
		added_at: '2026-01-01T10:00:00.000Z'
	});
	expect(
		(await c.submit(op('list.rename', { list_uid, name: 'New', base_seq: restored.seq }))).status
	).toBe('applied');
	expect((await c.submit(op('list.delete', { list_uid }))).status).toBe('applied');
	expect(db().prepare('SELECT * FROM items').all()).toEqual([]);
	expect(db().prepare('SELECT count(*) AS n FROM deletions').get()).toEqual({ n: 3 });
	expect(await c.submit(duplicate)).toEqual(refused);
	await client().submit(duplicate, 401);
});

it('reads zero-version legacy rows without exposing invalid stored fields', async () => {
	const c = signedInClient(db());
	const list_uid = id(),
		uid = id();
	await c.submit(op('list.create', { uid: list_uid, name: 'Legacy' }));
	await c.submit(op('item.add', { list_uid, uid, name: 'Milk' }));
	db()
		.prepare('UPDATE lists SET changed_seq=0,list_tags=?,tag_colors=?')
		.run('["Zoo",2,"apple","Apple"]', '{"Zoo":2}');
	// Simulate a database from before field constraints. This file belongs only to this test.
	db().exec(
		"DROP TRIGGER items_field_rules_update;UPDATE items SET changed_seq=0,quantity=NULL,description=NULL,done=1,completed_at='invalid',active_tags='bad json',added_at=NULL"
	);
	const full = await c.feed();
	expect(full.lists[0]).toMatchObject({
		changed_seq: 0,
		tags: ['apple', 'Apple', 'Zoo'],
		tag_settings: { colors: { Zoo: 2 } }
	});
	expect(full.items).toMatchObject([
		{ uid, changed_seq: 0, quantity: 1, description: '', tags: [], completed_at: null }
	]);
});
it('prunes only the expired prefix while preserving the cursor and forcing stale clients to reload', async () => {
	const c = signedInClient(db());
	const list_uid = id();
	await c.submit(op('list.create', { uid: list_uid, name: 'Test' }));
	const items = [id(), id(), id()];
	for (const uid of items) await c.submit(op('item.add', { list_uid, uid, name: uid }));
	const before = (await c.feed()).seq;
	for (const item_uid of items) await c.submit(op('item.delete', { list_uid, item_uid }));
	const current = (await c.feed()).seq;
	db().prepare("UPDATE deletions SET created_at='2000-01-01' WHERE uid=?").run(items[1]);
	const { runtime } = await import('./runtime');
	const { maintainFeedDeletions } = await import('./deletion-retention');
	const { Effect } = await import('effect');
	await runtime.runPromise(Effect.scoped(maintainFeedDeletions));
	expect(db().prepare('SELECT uid FROM deletions').all()).toEqual([{ uid: items[2] }]);
	expect(db().prepare('SELECT * FROM share_seq_floors').all()).toEqual([
		{ list_uid, changed_seq: current - 1 }
	]);
	expect(await c.feed(room, before)).toEqual(await c.feed());
	expect(await c.feed(room, current - 1)).toMatchObject({
		seq: current,
		full: false,
		deletions: [{ uid: items[2], kind: 'item' }]
	});
});

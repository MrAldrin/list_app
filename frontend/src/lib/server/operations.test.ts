import { expect, it } from 'vitest';
import { id, signedInClient, op, room, serverDatabase, stockedList } from '../test-support/server';

const db = serverDatabase();
const latest = Number.MAX_SAFE_INTEGER;
const restore = {
	name: 'Milk',
	description: 'Notes',
	quantity: 3,
	done: true,
	tags: ['sale'],
	completed_at: '2026-03-29T12:00:01.456789+02:00',
	add_count: 4,
	added_at: '2026-03-15T00:00:00Z'
};

it('applies each op once, stores business refusals, and rolls back even if saving the answer fails', async () => {
	const c = signedInClient(db());
	const target = await stockedList(c);
	const delta = op('item.quantity_delta', { ...target, delta: 3 });
	const before = await c.feed();
	db().exec(
		"CREATE TRIGGER fail BEFORE INSERT ON processed_ops BEGIN SELECT RAISE(ABORT,'fail'); END"
	);
	await c.submit(delta, 503);
	expect(await c.feed()).toEqual(before);
	db().exec('DROP TRIGGER fail');
	const first = await c.submit(delta);
	expect(first).toMatchObject({
		status: 'applied',
		seq: before.seq + 1,
		result: { changed_seq: before.seq + 1 }
	});
	expect(await c.submit(Object.fromEntries(Object.entries(delta).reverse()))).toEqual(first);
	expect((await c.submit({ ...delta, delta: 4 }, 409)).error.code).toBe('op_id_reused');
	expect((await c.feed()).items[0].quantity).toBe(4);
	const stale = op('item.edit', {
		...target,
		base_seq: before.seq,
		name: 'Other',
		description: ''
	});
	const rejected = await c.submit(stale);
	expect(rejected.code).toBe('changed_meanwhile');
	await c.submit(op('item.delete', target));
	expect(await c.submit(stale)).toEqual(rejected);
	expect((await c.submit({ ...stale, op_id: id() })).code).toBe('item_not_found');
});
it('serializes racing adds and deltas and preserves the first spelling and identity', async () => {
	const a = signedInClient(db()),
		b = signedInClient(db());
	const list_uid = id();
	await a.submit(op('list.create', { name: ' Straße ', uid: list_uid }));
	expect((await b.submit(op('list.create', { name: 'STRASSE' }))).result).toMatchObject({
		created: false,
		list_uid
	});
	const results = await Promise.all([
		a.submit(op('item.add', { list_uid, name: '\u0085Rice\t' })),
		b.submit(op('item.add', { list_uid, name: 'rICE' }))
	]);
	const applied = results.find((r) => r.status === 'applied');
	const item_uid = applied.result.item_uid;
	expect(results.find((r) => r.status === 'rejected')).toMatchObject({
		code: 'duplicate_active',
		item_uid
	});
	const add = op('item.quantity_delta', { list_uid, item_uid, delta: 4 });
	await Promise.all([
		a.submit(add),
		b.submit(add),
		b.submit(op('item.quantity_delta', { list_uid, item_uid, delta: 7 }))
	]);
	const { items } = await a.feed();
	expect(items).toEqual([
		expect.objectContaining({
			uid: item_uid,
			name: expect.stringMatching(/^(Rice|rICE)$/),
			quantity: 12,
			add_count: 1
		})
	]);
});
it('compares only sent fields on stale edits and distinguishes repeated intent from a contrary write', async () => {
	const c = signedInClient(db());
	const target = await stockedList(c);
	const base_seq = (await c.feed()).seq;
	const tick = async (done: boolean, base_seq?: number) =>
		c.submit(op('item.set_done', { ...target, done, base_seq }));
	const first = await tick(true, base_seq);
	expect((await tick(true, 0)).seq).toBe(first.seq);
	expect((await tick(false, base_seq)).code).toBe('changed_meanwhile');
	const next = await tick(false, first.seq);
	expect((await tick(true, first.seq)).code).toBe('changed_meanwhile');
	expect((await tick(false)).seq).toBe(next.seq);
	await c.submit(op('item.quantity_delta', { ...target, delta: 3 }));
	const edit = { ...target, name: 'Milk', description: '', base_seq };
	for (const changes of [{}, { quantity: null }, { quantity: 4 }])
		expect((await c.submit(op('item.edit', { ...edit, ...changes }))).status).toBe('applied');
	for (const changes of [
		{ name: 'milk' },
		{ description: 'different' },
		{ quantity: 1 },
		{ date: '2026-12-20' }
	])
		expect((await c.submit(op('item.edit', { ...edit, ...changes }))).code).toBe(
			'changed_meanwhile'
		);
	expect((await c.feed()).items[0]).toMatchObject({
		quantity: 4,
		add_count: 2,
		completed_at: null,
		done: false
	});
});
it('keeps date-only and timed cycles private, restarts only when the schedule or completion changes', async () => {
	const c = signedInClient(db());
	const target = await stockedList(c);
	const edit = (fields: Record<string, unknown>) =>
		c.submit(
			op('item.edit', { ...target, name: 'Milk', description: '', base_seq: latest, ...fields })
		);
	const cycle = () => db().prepare('select due_cycle,due_cycle_started_at from items').get();
	const date = '2027-03-28';
	const timed = { date, due_time: '02:30', due_timezone: 'Europe/Oslo' };
	expect((await edit({ date, due_time: '12:00' })).code).toBe('invalid_due');
	expect((await edit({ ...timed, due_timezone: 'Missing/Zone' })).code).toBe(
		'time_zone_unavailable'
	);
	expect((await edit(timed)).status).toBe('applied');
	const original = cycle();
	expect(original).toMatchObject({
		due_cycle: expect.any(String),
		due_cycle_started_at: expect.any(String)
	});
	await edit({ description: 'notes', quantity: 2 });
	expect(cycle()).toEqual(original);
	const { items } = await c.feed();
	expect(items[0]).toMatchObject({ ...timed, due_at: '2027-03-28T01:00:00.000Z' });
	expect(items[0]).not.toHaveProperty('due_cycle_started_at');
	await c.submit(op('item.set_done', { ...target, done: true }));
	expect(cycle()).toEqual(original);
	const again = op('item.add', { list_uid: target.list_uid, name: 'MILK' });
	const answer = await c.submit(again);
	expect(answer.result).toMatchObject({ outcome: 'restored', item_uid: target.item_uid });
	const reopened = cycle();
	expect(reopened).not.toEqual(original);
	expect(await c.submit(again)).toEqual(answer);
	expect(cycle()).toEqual(reopened);
	await edit({ due_time: null });
	expect(cycle()).not.toEqual(reopened);
	expect((await c.feed()).items[0]).toMatchObject({
		date,
		due_time: null,
		due_at: null,
		due_timezone: null,
		add_count: 2
	});
	await edit({ date: null });
	expect(cycle()).toEqual({ due_cycle: null, due_cycle_started_at: null });
});
it('undo creates a fresh identity, preserves history, and never lets a stale delete touch the replacement', async () => {
	const c = signedInClient(db());
	const { list_uid, item_uid } = await stockedList(c);
	const undo = op('item.restore', {
		list_uid,
		...restore,
		date: '2027-10-31',
		due_time: '02:30',
		due_timezone: 'Europe/Oslo'
	});
	expect((await c.submit(undo)).code).toBe('undo_name_taken');
	const removed = await c.submit(op('item.delete', { list_uid, item_uid }));
	expect((await c.submit(op('item.delete', { list_uid, item_uid }))).seq).toBe(removed.seq);
	await c.submit({ ...undo, op_id: id(), uid: item_uid }, 422);
	const restored = await c.submit({ ...undo, op_id: id() });
	expect(restored.result.item_uid).not.toBe(item_uid);
	await c.submit(op('item.delete', { list_uid, item_uid }));
	expect((await c.feed()).items).toMatchObject([
		{
			...restore,
			completed_at: '2026-03-29T10:00:01.456789Z',
			added_at: '2026-03-15T00:00:00.000Z',
			due_at: '2027-10-31T00:30:00.000Z',
			uid: restored.result.item_uid
		}
	]);
});
it('rejects malformed fields before reserving operation IDs', async () => {
	const c = signedInClient(db());
	const target = await stockedList(c);
	const { list_uid } = target;
	const before = await c.feed();
	for (const body of [
		op('list.create', { uid: list_uid, name: 'New' }),
		op('item.add', { list_uid, uid: target.item_uid, name: 'new' }),
		op('item.edit', { ...target, name: 'N', description: '' }),
		op('item.edit', { ...target, name: 'N', description: '', base_seq: 0, due_cycle: 'fake' }),
		op('item.restore', { list_uid, ...restore, completed_at: 'bad' }),
		op('item.restore', { list_uid, ...restore, add_count: 0 }),
		op('item.toggle_tag', { ...target, tag: 'a', active: 1 }),
		op('list.visibility', { list_uid, age_days: 0 }),
		op('list.tag_color', { list_uid, tag: 'x', color: 7 }),
		op('list.tag_settings', { list_uid }),
		op('list.rename', { list_uid, name: 'N' }),
		op('bad')
	]) {
		expect((await c.submit(body, 422)).error.code).toBe('invalid_request');
		expect(
			db().prepare('SELECT * FROM processed_ops WHERE op_id=?').get(body.op_id)
		).toBeUndefined();
	}
	expect(await c.feed()).toEqual(before);
});
it('enforces per-room, per-list and per-field limits after trimming without blocking existing names', async () => {
	const c = signedInClient(db());
	const target = await stockedList(c);
	const { list_uid } = target;
	expect((await c.submit(op('room.rename', { name: ' ' + '😀'.repeat(100) + ' ' }))).status).toBe(
		'applied'
	);
	for (const [name, code] of [
		['  ', 'invalid_name'],
		['a'.repeat(101), 'too_long']
	])
		expect((await c.submit(op('list.create', { name }))).code).toBe(code);
	db().exec(
		"WITH RECURSIVE t(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM t WHERE n<98) INSERT INTO lists(name,room_id,slug,share_token) SELECT 'list'||n,1,'list'||n,'token'||n FROM t"
	);
	expect((await c.submit(op('list.create', { name: 'last' }))).result.created).toBe(true);
	expect((await c.submit(op('list.create', { name: 'extra' }))).code).toBe('too_many');
	expect((await c.submit(op('list.create', { name: 'LAST' }))).result.created).toBe(false);
	db().function('listr_normalize_item_name', (v) => v);
	db().function('listr_item_name_key', (v) => v);
	db().exec(
		"WITH RECURSIVE t(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM t WHERE n<998) INSERT INTO items(name,name_key,list_id,done) SELECT 'i'||n,'i'||n,1,0 FROM t"
	);
	expect((await c.submit(op('item.add', { list_uid, name: 'last' }))).status).toBe('applied');
	expect((await c.submit(op('item.add', { list_uid, name: 'extra' }))).code).toBe('too_many');
	expect((await c.submit(op('item.restore', { list_uid, ...restore, name: 'extra' }))).code).toBe(
		'too_many'
	);
	db()
		.prepare('update lists set list_tags=? where id=1')
		.run(JSON.stringify(Array.from({ length: 50 }, (_, n) => `tag${n}`)));
	expect((await c.submit(op('list.tag_add', { list_uid, tag: 'extra' }))).code).toBe('too_many');
	expect((await c.submit(op('list.tag_add', { list_uid, tag: 'tag1' }))).status).toBe('applied');
	expect((await c.feed(room)).items).toHaveLength(1000);
});
it('refuses names that another list or item uses, but lets a row change its own spelling', async () => {
	const c = signedInClient(db());
	const milk = await stockedList(c);
	const { list_uid } = milk;
	await c.submit(op('list.create', { name: 'Garden' }));
	await c.submit(op('item.add', { list_uid, name: 'Eggs' }));
	const before = await c.feed();
	const renameList = (name: string) =>
		c.submit(op('list.rename', { list_uid, name, base_seq: latest }));
	const renameItem = (name: string) =>
		c.submit(op('item.edit', { ...milk, name, description: '', base_seq: latest }));
	expect(await renameList(' GARDEN ')).toMatchObject({ code: 'duplicate_name', seq: before.seq });
	expect(await renameItem(' eGGS ')).toMatchObject({ code: 'duplicate_name', seq: before.seq });
	expect(await c.feed()).toEqual(before);
	expect((await renameList('SHOP')).status).toBe('applied');
	expect((await renameItem('MILK')).status).toBe('applied');
	const after = await c.feed();
	expect(after.lists.map((l: { name: string }) => l.name)).toEqual(['SHOP', 'Garden']);
	expect(after.items.map((i: { name: string }) => i.name)).toEqual(['MILK', 'Eggs']);
});
it('renames only the current room and refuses to change a list that is gone', async () => {
	const c = signedInClient(db());
	db().exec("INSERT INTO rooms(name,slug,password_hash) VALUES('Other','other','unused')");
	const names = () => db().prepare('SELECT name FROM rooms ORDER BY id').all();
	const renamed = await c.submit(op('room.rename', { name: 'Cabin' }));
	expect(names()).toEqual([{ name: 'Cabin' }, { name: 'Other' }]);
	expect((await c.submit(op('room.rename', { name: 'Cabin' }))).seq).toBe(renamed.seq);
	const list_uid = id();
	for (const body of [
		op('list.rename', { list_uid, name: 'New', base_seq: 0 }),
		op('list.delete', { list_uid }),
		op('item.add', { list_uid, name: 'New' })
	])
		expect((await c.submit(body)).code).toBe('list_unavailable');
});
it('refuses a schedule that is incomplete or outside the calendar and keeps the saved one', async () => {
	const c = signedInClient(db());
	const target = await stockedList(c);
	const edit = (fields: Record<string, unknown>) =>
		c.submit(
			op('item.edit', { ...target, name: 'Milk', description: '', base_seq: latest, ...fields })
		);
	const due_timezone = 'Europe/Oslo';
	for (const fields of [
		{ due_time: '12:00' },
		{ due_timezone },
		{ date: null, due_time: '12:00', due_timezone },
		{ date: '2027-01-01', due_timezone },
		{ date: '2027-01-01', due_time: null, due_timezone },
		{ date: '2027-01-01', due_time: '12:00', due_timezone: null },
		{ date: '0001-01-01', due_time: '00:00', due_timezone: 'Asia/Tokyo' }
	])
		expect((await edit(fields)).code, JSON.stringify(fields)).toBe('invalid_due');
	await edit({ date: '2027-01-01', due_time: '12:00', due_timezone });
	const [saved] = (await c.feed()).items;
	expect((await edit({ due_timezone: null })).code).toBe('invalid_due');
	expect((await c.feed()).items).toEqual([saved]);
	expect((await edit({ due_time: '13:00' })).status).toBe('applied');
	expect((await c.feed()).items[0]).toMatchObject({
		due_timezone,
		due_at: '2027-01-01T12:00:00.000Z'
	});
});
it('restores what undo sent, with safe defaults, and refuses ambiguous timestamps', async () => {
	const c = signedInClient(db());
	const { list_uid } = await stockedList(c);
	const undo = (fields: Record<string, unknown>, status = 200) =>
		c.submit(op('item.restore', { list_uid, ...restore, ...fields }), status);
	for (const completed_at of [
		'2026-03-29T12:00:60Z',
		'2026-03-29T12:00:00+02:00[Europe/Oslo]',
		'2026-02-30T12:00:00Z'
	])
		await undo({ name: 'Bad', completed_at }, 422);
	expect((await undo({ name: 'Long', description: 'a'.repeat(1001) })).code).toBe('too_long');
	await undo({ name: 'Local', completed_at: '2026-03-29 12:00:01', description: ' as typed ' });
	await undo({
		name: 'Open',
		done: false,
		quantity: 0,
		add_count: undefined,
		description: '😀'.repeat(1000)
	});
	expect((await c.feed()).items.slice(1)).toMatchObject([
		{ name: 'Local', completed_at: '2026-03-29T12:00:01.000000Z', description: ' as typed ' },
		{ name: 'Open', done: false, completed_at: null, quantity: 1, add_count: 1 }
	]);
});
it('keeps the quantity at one or more and records completion to the microsecond', async () => {
	const c = signedInClient(db());
	const target = await stockedList(c);
	const add = (delta: number) => c.submit(op('item.quantity_delta', { ...target, delta }));
	await add(1);
	const low = await add(-5);
	expect((await c.feed()).items[0].quantity).toBe(1);
	expect((await add(-1)).seq).toBe(low.seq);
	await c.submit(
		op('item.edit', { ...target, name: 'Milk', description: '', quantity: -3, base_seq: latest })
	);
	await c.submit(op('item.set_done', { ...target, done: true }));
	expect((await c.feed()).items[0]).toMatchObject({
		quantity: 1,
		completed_at: expect.stringMatching(/\.\d{6}Z$/)
	});
});

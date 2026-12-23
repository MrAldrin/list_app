import { expect, it } from 'vitest';
import { id, signedInClient, op, room, serverDatabase, stockedList } from '../test-support/server';

const db = serverDatabase();
async function setup() {
	const c = signedInClient(db());
	const milk = await stockedList(c);
	const { list_uid } = milk;
	const apply = async (type: string, fields: Record<string, unknown>) => {
		const result = await c.submit(op(type, { list_uid, ...fields }));
		expect(result.status).toBe('applied');
		return result;
	};
	const delta = (since: number) => c.feed(room, since);
	return { c, apply, milk, list_uid, delta };
}
it('trims names, counts characters and returns repeatable business refusals at the 50-tag limit', async () => {
	const { c, list_uid, apply, delta } = await setup();
	const boundary = '🥕'.repeat(30);
	const extra = Array.from({ length: 47 }, (_, i) => 'Extra ' + String(i).padStart(2, '0'));
	db().prepare('UPDATE lists SET list_tags=? WHERE uid=?').run(JSON.stringify(extra), list_uid);
	for (const tag of ['  Market  ', 'market']) await apply('list.tag_add', { tag });
	const before = (await apply('list.tag_add', { tag: boundary })).seq;
	expect((await apply('list.tag_add', { tag: boundary })).seq).toBe(before);
	expect((await apply('list.tag_remove', { tag: 'missing' })).seq).toBe(before);
	expect((await apply('list.tag_rename', { tag: 'Market', new_tag: 'Market' })).seq).toBe(before);
	for (const [kind, fields, code] of [
		['list.tag_add', { tag: 'Overflow' }, 'too_many'],
		['list.tag_add', { tag: ' ' }, 'invalid_name'],
		['list.tag_add', { tag: boundary + '🥕' }, 'too_long'],
		['list.tag_color', { tag: 'missing', color: 0 }, 'unknown_tag'],
		['list.tag_rename', { tag: 'missing', new_tag: 'new' }, 'unknown_tag'],
		['list.tag_rename', { tag: 'Market', new_tag: 'market' }, 'duplicate_name'],
		['item.toggle_tag', { tag: 'Market', item_uid: id() }, 'item_not_found']
	] as const) {
		const body = op(kind, { list_uid, ...fields });
		const rejected = await c.submit(body);
		expect(rejected).toMatchObject({ status: 'rejected', code, seq: before });
		expect(await c.submit(body)).toEqual(rejected);
	}
	expect((await c.submit(op('list.tag_add', { list_uid: id(), tag: 'new' }))).code).toBe(
		'list_unavailable'
	);
	const invalid = op('list.tag_color', { list_uid, tag: 'Market', color: 7 });
	await c.submit(invalid, 422);
	expect(
		db().prepare('SELECT 1 FROM processed_ops WHERE op_id=?').get(invalid.op_id)
	).toBeUndefined();
	expect(await delta(before)).toMatchObject({ items: [], lists: [], deletions: [] });
	expect((await c.feed()).lists[0].tags).toEqual([...extra, 'Market', 'market', boundary]);
});
it('renames assignments atomically, deduplicates in list order and stamps only affected rows', async () => {
	const { c, milk, list_uid, apply, delta } = await setup();
	const eggs = id(),
		other = id(),
		foreign = id();
	await apply('item.add', { name: 'Eggs', uid: eggs });
	await c.submit(op('list.create', { name: 'Other', uid: other }));
	await apply('item.add', { list_uid: other, name: 'bread', uid: foreign });
	expect(
		(await c.submit(op('item.toggle_tag', { list_uid, item_uid: foreign, tag: 'A' }))).code
	).toBe('item_not_found');
	await apply('item.toggle_tag', { list_uid: other, item_uid: foreign, tag: 'A' });
	for (const tag of ['Z', 'A']) await apply('list.tag_add', { tag });
	await apply('list.tag_color', { tag: 'A', color: 6 });
	for (const tag of ['Z', 'A', 'B']) await apply('item.toggle_tag', { ...milk, tag, active: true });
	const before = (await apply('item.toggle_tag', { item_uid: eggs, tag: 'A', active: true })).seq;
	const rename = op('list.tag_rename', { list_uid, tag: 'A', new_tag: ' B ' });
	const saved = await c.feed();
	db().exec(
		"CREATE TRIGGER fail BEFORE UPDATE OF active_tags ON items WHEN old.name='Eggs' BEGIN SELECT RAISE(ABORT,'fail'); END"
	);
	await c.submit(rename, 503);
	expect(await c.feed()).toEqual(saved);
	db().exec('DROP TRIGGER fail');
	const renamed = await c.submit(rename);
	expect(renamed.status).toBe('applied');
	expect(await c.submit(rename)).toEqual(renamed);
	const changed = await delta(before);
	expect(changed).toMatchObject({
		lists: [
			{
				changed_seq: renamed.result.changed_seq,
				tags: ['B', 'Z'],
				tag_settings: { colors: { B: 6 } }
			}
		],
		items: [
			{ uid: milk.item_uid, tags: ['Z', 'B'] },
			{ uid: eggs, tags: ['B'] }
		]
	});
	expect(await delta(changed.seq)).toMatchObject({
		seq: changed.seq,
		full: false,
		lists: [],
		items: [],
		deletions: []
	});
	expect(
		(await c.submit(op('item.edit', { ...milk, name: 'cream', description: '', base_seq: before })))
			.code
	).toBe('changed_meanwhile');
	const hidden = await apply('list.tag_settings', { show_on_items: false });
	expect(await delta(changed.seq)).toMatchObject({
		seq: hidden.seq,
		full: false,
		items: [],
		lists: [{ tag_settings: { show_on_items: false } }]
	});
	const prior = await apply('list.tag_settings', { only_item_tags: true });
	const single = await apply('list.tag_settings', { mode: 'single' });
	expect(await delta(prior.seq)).toMatchObject({
		items: [{ uid: milk.item_uid, tags: ['B'] }],
		lists: [
			{
				tag_settings: {
					mode: 'single',
					show_on_items: false,
					only_item_tags: true,
					colors: { B: 6 }
				}
			}
		]
	});
	expect((await apply('item.toggle_tag', { ...milk, tag: 'B', active: true })).seq).toBe(
		single.seq
	);
	const applied = await apply('item.toggle_tag', { ...milk, tag: 'Z', active: true });
	expect((await delta(single.seq)).items).toMatchObject([{ tags: ['Z'] }]);
	expect((await apply('item.toggle_tag', { ...milk, tag: 'B', active: false })).seq).toBe(
		applied.seq
	);
	const removed = await apply('list.tag_remove', { tag: 'B' });
	const result = await delta(applied.seq);
	expect(result).toMatchObject({
		seq: removed.seq,
		lists: [{ tags: ['Z'] }],
		items: [{ uid: eggs, tags: [] }]
	});
	expect(result.lists[0].tag_settings.colors).toEqual({});
	await apply('list.tag_add', { tag: 'B' });
	expect((await c.feed()).items).toMatchObject([
		{ uid: milk.item_uid, tags: ['Z'] },
		{ uid: eggs, tags: [] },
		{ uid: foreign, tags: ['A'] }
	]);
});
it('clears legacy assignments only when adding a new exact tag in this list', async () => {
	const { c, apply, milk, list_uid, delta } = await setup();
	const other = id(),
		foreign = id();
	await c.submit(op('list.create', { name: 'Other', uid: other }));
	await apply('item.add', { list_uid: other, uid: foreign, name: 'Bread' });
	db().prepare('UPDATE items SET active_tags=?').run('["Market","market"]');
	const before = await c.feed();
	expect(before.items).toMatchObject([
		{ uid: milk.item_uid, tags: ['Market', 'market'] },
		{ uid: foreign, tags: ['Market', 'market'] }
	]);
	const added = await apply('list.tag_add', { tag: ' Market ' });
	expect(await delta(before.seq)).toMatchObject({
		seq: added.seq,
		lists: [{ uid: list_uid, tags: ['Market'], changed_seq: added.result.changed_seq }],
		items: [{ uid: milk.item_uid, tags: ['market'], changed_seq: added.seq }]
	});
	expect(added.seq).toBeGreaterThan(added.result.changed_seq);
	expect(added.result.changed_seq).toBeGreaterThan(before.seq);
	const restored = await apply('item.toggle_tag', { ...milk, tag: 'Market', active: true });
	expect((await apply('list.tag_add', { tag: 'Market' })).seq).toBe(restored.seq);
	expect((await c.feed()).items).toMatchObject([
		{ uid: milk.item_uid, tags: ['market', 'Market'] },
		{ uid: foreign, tags: ['Market', 'market'] }
	]);
});
it('merges visibility settings without filtering checked rows or touching their versions', async () => {
	const { c, milk, list_uid, apply, delta } = await setup();
	const base_seq = (await c.feed()).lists[0].changed_seq;
	const checked = await apply('item.set_done', { ...milk, done: true });
	const limits = { age_days: 1, recent_count: 100000 };
	await apply('list.visibility', limits);
	for (const age_days of [0, 100001, 1.5])
		await c.submit(op('list.visibility', { list_uid, age_days }), 422);
	const before = await apply('list.visibility', { mode: 'all' });
	expect((await apply('list.visibility', { mode: 'all' })).seq).toBe(before.seq);
	expect((await c.submit(op('list.rename', { list_uid, name: 'new', base_seq }))).code).toBe(
		'changed_meanwhile'
	);
	expect((await delta(checked.seq)).items).toEqual([]);
	expect(await c.feed()).toMatchObject({
		lists: [{ hide_done: { ...limits, mode: 'all' } }],
		items: [{ uid: milk.item_uid, done: true, completed_at: expect.any(String) }]
	});
	await apply('list.visibility', { mode: 'off' });
	expect((await c.feed()).lists[0].hide_done).toEqual({ ...limits, mode: 'off' });
});
it('switches tags one at a time and treats repeated settings as no change', async () => {
	const { c, milk, apply } = await setup();
	const shown = async () => (await c.feed()).items[0].tags;
	for (const tag of ['B', 'A']) await apply('list.tag_add', { tag });
	for (const tag of ['B', 'A']) await apply('item.toggle_tag', { ...milk, tag });
	expect(await shown()).toEqual(['B', 'A']);
	await apply('item.toggle_tag', { ...milk, tag: 'B', active: false });
	expect(await shown()).toEqual(['A']);
	await apply('item.toggle_tag', { ...milk, tag: 'A' });
	expect(await shown()).toEqual([]);
	const colors = async () => (await c.feed()).lists[0].tag_settings.colors;
	const none = await apply('list.tag_color', { tag: 'A', color: null });
	const red = await apply('list.tag_color', { tag: 'A', color: 0 });
	expect(red.seq).toBeGreaterThan(none.seq);
	expect((await apply('list.tag_color', { tag: 'A', color: 0 })).seq).toBe(red.seq);
	expect(await colors()).toEqual({ A: 0 });
	await apply('list.tag_color', { tag: 'A', color: null });
	expect(await colors()).toEqual({});
	const settings = { mode: 'multi', show_on_items: true, only_item_tags: false };
	const same = await apply('list.tag_settings', settings);
	expect((await apply('list.tag_settings', settings)).seq).toBe(same.seq);
});
it('keeps the first tag in list order when a list changes to one tag per item', async () => {
	const { c, milk, apply } = await setup();
	for (const tag of ['A', 'B', 'C']) await apply('list.tag_add', { tag });
	for (const tag of ['Unknown', 'C', 'A', 'B']) await apply('item.toggle_tag', { ...milk, tag });
	await apply('list.tag_settings', { mode: 'single' });
	expect((await c.feed()).items[0].tags).toEqual(['A']);
	await apply('item.toggle_tag', { ...milk, tag: 'B' });
	expect((await c.feed()).items[0].tags).toEqual(['B']);
});

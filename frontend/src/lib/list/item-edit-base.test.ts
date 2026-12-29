import { expect, it } from 'vitest';
import type { Item } from '#lib/data/index.ts';
import { makeItem, makeList } from '#lib/data/test-helpers.ts';
import { itemEditBase } from './items.ts';

const opened = makeItem(makeList().uid, { changed_seq: 5 });

it('uses the settled tag-only version without changing draft fields', () => {
	const tagged = { ...opened, tags: ['Shop'], changed_seq: 6 };
	expect(itemEditBase(opened, tagged)).toBe(tagged);
});

it('uses the settled version when only pictures changed', () => {
	const pictured = { ...opened, pictures: ['picture'], changed_seq: 6 };
	expect(itemEditBase(opened, pictured)).toBe(pictured);
});

it.each([
	{ name: 'Other' },
	{ description: 'Someone else wrote this' },
	{ quantity: 2 },
	{ date: '2026-11-11' },
	{ due_time: '12:00' },
	{ due_timezone: 'UTC' },
	{ done: true },
	{ add_count: 3 },
	{ uid: 'another-item' },
	{ list_uid: 'another-list' }
] satisfies Partial<Item>[])(
	'keeps the opening conflict base when other data changes: %j',
	(changes) => {
		expect(itemEditBase(opened, { ...opened, ...changes, tags: ['Shop'], changed_seq: 6 })).toBe(
			opened
		);
	}
);

it('uses the settled version when only the times that the server sets changed', () => {
	// An item opened before the server answered the add has the placeholder seq 0
	// and this device's own time. Saving on that base would always be refused.
	const unanswered = { ...opened, changed_seq: 0, added_at: '2026-11-11T12:00:00.123Z' };
	const settled = {
		...opened,
		changed_seq: 6,
		added_at: '2026-11-11T12:00:01Z',
		completed_at: '2026-11-11T12:00:01Z',
		due_at: '2026-11-12T12:00:00Z'
	};
	expect(itemEditBase(unanswered, settled)).toBe(settled);
});

it('keeps the opening base when the item disappeared', () => {
	expect(itemEditBase(opened, undefined)).toBe(opened);
});

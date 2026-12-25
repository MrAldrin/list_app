import { describe, expect, it } from 'vitest';
import {
	addedLabel,
	addFeedback,
	checkFeedback,
	formatItemDate,
	itemSuggestions,
	usualItemSuggestions,
	lastAddedLabel,
	loadItemSort,
	loadShowQuantities,
	quantityBadge,
	saveItemSort,
	saveShowQuantities,
	stepQuantity
} from './items';

const named = (...names: string[]) => names.map((name) => ({ name, add_count: 1 }));

describe('itemSuggestions', () => {
	it('suggests nothing for empty text', () => {
		expect(itemSuggestions(named('milk'), '  ')).toEqual([]);
	});

	it('finds names that contain the text, ignoring case and outer spaces', () => {
		expect(itemSuggestions(named('Milk', 'bread', 'Oat Milk'), ' MIL ')).toEqual([
			'Milk',
			'Oat Milk'
		]);
	});

	it('ranks equal matches most-added first, then by code point', () => {
		const items = [
			{ name: 'be', add_count: 1 },
			{ name: 'ae', add_count: 1 },
			{ name: 'ce', add_count: 4 },
			{ name: 'de', add_count: 2 }
		];
		expect(itemSuggestions(items, 'e')).toEqual(['ce', 'de', 'ae', 'be']);
	});

	it('ranks the whole name, then its start, then a later word, then inside a word', () => {
		const items = [
			{ name: 'grovbrød', add_count: 9 },
			{ name: 'godt brød', add_count: 5 },
			{ name: 'brødskiver', add_count: 2 },
			{ name: 'Brød', add_count: 1 }
		];
		expect(itemSuggestions(items, 'brød')).toEqual(['Brød', 'brødskiver', 'godt brød', 'grovbrød']);
		expect(itemSuggestions(named('as', 'salt'), 's')).toEqual(['salt', 'as']);
	});

	it('starts a word after any sign, and looks past an earlier match inside a word', () => {
		expect(itemSuggestions(named('ab-ost', 'aost', 'kost/ost', 'løst ost'), 'ost')).toEqual([
			'ab-ost',
			'kost/ost',
			'løst ost',
			'aost'
		]);
	});

	it('ranks before it cuts to ten, so the typed word is never left out', () => {
		const compounds = Array.from({ length: 12 }, (_, i) => ({ name: `a${i}ost`, add_count: 5 }));
		expect(itemSuggestions([...compounds, { name: 'ost', add_count: 1 }], 'ost')[0]).toBe('ost');
	});

	it('keeps at most ten', () => {
		const items = named(...Array.from({ length: 12 }, (_, i) => `e${String(i).padStart(2, '0')}`));
		expect(itemSuggestions(items, 'e')).toHaveLength(10);
		expect(itemSuggestions(items, 'e')[9]).toBe('e09');
	});

	it('lists a name once', () => {
		expect(itemSuggestions(named('milk', 'milk'), 'milk')).toEqual(['milk']);
	});

	it('ranks a repeated name by its highest count', () => {
		const items = [
			{ name: 'milk', add_count: 1 },
			{ name: 'oat milk', add_count: 2 },
			{ name: 'milk', add_count: 3 }
		];
		expect(itemSuggestions(items, 'milk')).toEqual(['milk', 'oat milk']);
	});
});

describe('usualItemSuggestions', () => {
	const items = [
		{ name: 'oat milk', done: true, add_count: 4 },
		{ name: 'Milk', done: true, add_count: 3 },
		{ name: 'apples', done: true, add_count: 3 },
		{ name: 'Bread', done: true, add_count: 3 },
		{ name: 'eggs', done: true, add_count: 1 },
		{ name: 'coffee', done: false, add_count: 20 }
	];

	it('returns no usual items when typing, but includes them for blank text', () => {
		expect(usualItemSuggestions(items, '')).toEqual(['oat milk', 'apples', 'Bread', 'Milk']);
		expect(usualItemSuggestions(items, '  ')).toEqual(['oat milk', 'apples', 'Bread', 'Milk']);
		expect(usualItemSuggestions(items, 'milk')).toEqual([]);
	});

	it('requires checked items with at least two adds', () => {
		expect(
			usualItemSuggestions(
				[
					{ name: 'new', done: true, add_count: 1 },
					{ name: 'active', done: false, add_count: 8 },
					{ name: 'checked', done: true, add_count: 2 }
				],
				''
			)
		).toEqual(['checked']);
	});

	it('ranks all usual items by count then case-insensitive name', () => {
		const input = [...items].reverse();
		expect(usualItemSuggestions(input, '')).toEqual(['oat milk', 'apples', 'Bread', 'Milk']);
	});
});

describe('addFeedback', () => {
	it('uses the NiceGUI texts', () => {
		expect(addFeedback('added', 'milk')).toEqual({ message: 'Added milk', kind: 'success' });
		expect(addFeedback('restored', 'milk')).toEqual({ message: 'Restored milk!', kind: 'info' });
	});
});

describe('checkFeedback', () => {
	it('names the item, neutral for both', () => {
		expect(checkFeedback('milk', true)).toEqual({ message: 'Checked milk', kind: 'info' });
		expect(checkFeedback('milk', false)).toEqual({ message: 'Unchecked milk', kind: 'info' });
	});
});

describe('quantityBadge', () => {
	it('shows ×N from 2 when the stepper is off', () => {
		expect(quantityBadge(1, false)).toBeNull();
		expect(quantityBadge(2, false)).toBe('×2');
	});

	it('is not needed when the stepper shows the number', () => {
		expect(quantityBadge(3, true)).toBeNull();
	});
});

describe('show quantities setting', () => {
	function memoryStorage(): Storage {
		const data = new Map<string, string>();
		return {
			get length() {
				return data.size;
			},
			clear: () => data.clear(),
			key: (index) => [...data.keys()][index] ?? null,
			getItem: (key) => data.get(key) ?? null,
			setItem: (key, value) => void data.set(key, value),
			removeItem: (key) => void data.delete(key)
		};
	}

	it('is off until saved, and saved per list', () => {
		const storage = memoryStorage();
		expect(loadShowQuantities('a', storage)).toBe(false);
		saveShowQuantities('a', true, storage);
		expect(loadShowQuantities('a', storage)).toBe(true);
		expect(loadShowQuantities('b', storage)).toBe(false);
		saveShowQuantities('a', false, storage);
		expect(loadShowQuantities('a', storage)).toBe(false);
	});

	it('works without storage', () => {
		const blocked = memoryStorage();
		blocked.getItem = () => {
			throw new Error('blocked');
		};
		blocked.setItem = blocked.getItem;
		expect(loadShowQuantities('a', blocked)).toBe(false);
		expect(() => saveShowQuantities('a', true, blocked)).not.toThrow();
		expect(loadShowQuantities('a', null)).toBe(false);
	});

	it('keeps the item sort per list, and name A–Z when none or an unknown one is saved', () => {
		const storage = memoryStorage();
		expect(loadItemSort('a', storage)).toMatchObject({ id: 'name-asc', key: 'name' });
		saveItemSort('a', 'added-asc', storage);
		expect(loadItemSort('a', storage)).toMatchObject({
			id: 'added-asc',
			key: 'added',
			reverse: true
		});
		expect(loadItemSort('b', storage)).toMatchObject({ id: 'name-asc' });
		storage.setItem('list-app:sort:a', 'by-colour');
		expect(loadItemSort('a', storage)).toMatchObject({ id: 'name-asc' });
		storage.setItem('list-app:sort:a', '');
		expect(loadItemSort('a', storage)).toMatchObject({ id: 'name-asc' });
	});

	it('works without storage for the item sort', () => {
		const blocked = memoryStorage();
		blocked.getItem = () => {
			throw new Error('blocked');
		};
		blocked.setItem = blocked.getItem;
		expect(loadItemSort('a', blocked)).toMatchObject({ id: 'name-asc' });
		expect(() => saveItemSort('a', 'date-asc', blocked)).not.toThrow();
		expect(loadItemSort('a', null)).toMatchObject({ id: 'name-asc' });
		expect(() => saveItemSort('a', 'date-asc', null)).not.toThrow();
	});
});

describe('stepQuantity', () => {
	it('adds the step and never goes below 1', () => {
		expect(stepQuantity(2, 1)).toBe(3);
		expect(stepQuantity(2, -1)).toBe(1);
		expect(stepQuantity(1, -1)).toBe(1);
	});
});

describe('formatItemDate', () => {
	it('shows the day and month, as written', () => {
		expect(formatItemDate('2026-10-18')).toBe('18 Oct');
		expect(formatItemDate('2026-01-05')).toBe('5 Jan');
		// The day must not shift with the time zone.
		expect(formatItemDate('2027-03-01')).toBe('1 Mar');
	});
});

describe('addedLabel', () => {
	it('says once for 1 and the count otherwise', () => {
		expect(addedLabel(1)).toBe('Added once');
		expect(addedLabel(2)).toBe('Added 2 times');
		expect(addedLabel(5)).toBe('Added 5 times');
	});
});

describe('lastAddedLabel', () => {
	// The expected text is built from local time, so the test passes in any time zone.
	it('shows the local date and 24-hour time of the last add', () => {
		const at = new Date(2026, 9, 18, 14, 8, 30);
		expect(lastAddedLabel(at.toISOString())).toBe('Last added 2026-10-18 14:08');
	});

	it('pads single-digit months, days, hours and minutes', () => {
		const at = new Date(2026, 0, 5, 9, 4, 0);
		expect(lastAddedLabel(at.toISOString())).toBe('Last added 2026-01-05 09:04');
	});

	it('shows midnight as 00:00', () => {
		const at = new Date(2026, 9, 18, 0, 0, 0);
		expect(lastAddedLabel(at.toISOString())).toBe('Last added 2026-10-18 00:00');
	});

	it('shows nothing for an item with no time, or a time that is not one', () => {
		expect(lastAddedLabel(null)).toBeNull();
		expect(lastAddedLabel('yesterday')).toBeNull();
	});
});

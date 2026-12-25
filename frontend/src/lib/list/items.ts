import { browserStorage } from '#lib/ui/browser-storage.ts';
import {
	compareCodePoints,
	ITEM_SORTS,
	itemSortChoice,
	type ItemSortChoice
} from '#lib/data/order.ts';
import { itemNameKey } from '#lib/data/overlay.ts';
import type { Item } from '#lib/data/index.ts';
import type { ToastKind } from '#lib/ui/toasts.svelte.ts';

/** Keep a dialog's conflict base unless only tags changed while it was open. */
export function itemEditBase(opened: Item, current: Item | undefined): Item {
	if (!current) return opened;
	// Not `added_at`, `completed_at` or `due_at`: the server sets them itself, so
	// its answer to this device's own change (such as the add) replaces our
	// estimate. Someone else's change to them also changes a field below.
	const fields = [
		'uid',
		'list_uid',
		'name',
		'description',
		'quantity',
		'date',
		'due_time',
		'due_timezone',
		'done',
		'add_count'
	] as const satisfies readonly (keyof Item)[];
	return fields.every((field) => opened[field] === current[field]) ? current : opened;
}

/** Shown when the list is gone or not in this room. */
export const UNAVAILABLE_LIST_MESSAGE = 'List not found. It may have been deleted.';

/** Shown when the list disappears while its page is open, so it surely was deleted. */
export const DELETED_LIST_MESSAGE = 'This list was deleted.';

/** A share link that opens no list, on load (NiceGUI's text). */
export const SHARE_UNAVAILABLE_MESSAGE = 'This list was deleted or you no longer have access.';

/** A share link that stopped working while its page was open (NiceGUI's text). */
export const SHARE_RESET_MESSAGE = 'This list was deleted or this share link was reset.';

/** How many names the add field suggests; about three show, the rest scroll. */
export const MAX_SUGGESTIONS = 10;

/** Usual items need at least two recorded adds. */
export const USUAL_ITEM_MIN_ADD_COUNT = 2;

/**
 * How well a name matches the text; lower is better. 0: the whole name.
 * 1: the start of the name. 2: the start of a later word. 3: inside a word,
 * such as the end of a compound word. Both are `itemNameKey` values, and the
 * name contains the text.
 */
function matchRank(name: string, text: string): number {
	if (name === text) return 0;
	if (name.startsWith(text)) return 1;
	for (let at = name.indexOf(text); at !== -1; at = name.indexOf(text, at + 1)) {
		if (!/[\p{L}\p{M}\p{N}]$/u.test(name.slice(0, at))) return 2;
	}
	return 3;
}

/**
 * Names the add field suggests while typing: the list's item names that
 * contain the typed text, at most ten. The best match is first (`matchRank`);
 * equal matches rank most-added first, then by name. Hidden
 * checked items count too, so typing finds them and a tap brings them back.
 */
export function itemSuggestions(
	items: readonly Pick<Item, 'name' | 'add_count'>[],
	typed: string
): string[] {
	const text = itemNameKey(typed);
	if (!text) return [];
	// A name listed twice ranks by its highest count.
	const matches = new Map<string, { rank: number; count: number }>();
	for (const { name, add_count } of items) {
		const key = itemNameKey(name);
		if (!key.includes(text)) continue;
		const count = Math.max(matches.get(name)?.count ?? 0, add_count);
		matches.set(name, { rank: matchRank(key, text), count });
	}
	return [...matches]
		.sort(
			([nameA, a], [nameB, b]) =>
				a.rank - b.rank || b.count - a.count || compareCodePoints(nameA, nameB)
		)
		.map(([name]) => name)
		.slice(0, MAX_SUGGESTIONS);
}

/**
 * Checked items added at least twice, most-added first, for the blank add field.
 * Open items are already on the list and are not shortcuts; typing keeps the
 * existing autocomplete in charge.
 */
export function usualItemSuggestions(
	items: readonly Pick<Item, 'name' | 'done' | 'add_count'>[],
	typed: string
): string[] {
	if (itemNameKey(typed)) return [];
	return items
		.filter((item) => item.done && item.add_count >= USUAL_ITEM_MIN_ADD_COUNT)
		.sort(
			(a, b) =>
				b.add_count - a.add_count ||
				compareCodePoints(itemNameKey(a.name), itemNameKey(b.name)) ||
				compareCodePoints(a.name, b.name)
		)
		.map((item) => item.name);
}

/** The toast after adding: NiceGUI's "Added milk" or "Restored milk!". */
export function addFeedback(
	outcome: 'added' | 'restored',
	name: string
): { message: string; kind: ToastKind } {
	return outcome === 'restored'
		? { message: `Restored ${name}!`, kind: 'info' }
		: { message: `Added ${name}`, kind: 'success' };
}

/** The toast after checking or unchecking an item: "Checked milk" or "Unchecked milk", both neutral. */
export function checkFeedback(name: string, done: boolean): { message: string; kind: ToastKind } {
	return { message: `${done ? 'Checked' : 'Unchecked'} ${name}`, kind: 'info' };
}

/**
 * The "×2" shown after an item's name, so everyone sees a quantity of 2 or
 * more. Null when the quantity is 1, or when the stepper already shows it.
 */
export function quantityBadge(quantity: number, showQuantities: boolean): string | null {
	return quantity > 1 && !showQuantities ? `×${quantity}` : null;
}

const SHOW_QUANTITIES_KEY = 'list-app:show-quantities:';

/**
 * "Show quantities" (the − / + stepper on every row) for one list. A personal
 * setting: saved in this browser only, off when nothing is saved.
 */
export function loadShowQuantities(listUid: string, storage = browserStorage()): boolean {
	try {
		return storage?.getItem(SHOW_QUANTITIES_KEY + listUid) === 'true';
	} catch {
		return false;
	}
}

/** Saves "Show quantities" for one list; does nothing where storage is blocked. */
export function saveShowQuantities(listUid: string, on: boolean, storage = browserStorage()): void {
	try {
		if (on) storage?.setItem(SHOW_QUANTITIES_KEY + listUid, 'true');
		else storage?.removeItem(SHOW_QUANTITIES_KEY + listUid);
	} catch {
		// Storage full or blocked: the switch still works until the page is left.
	}
}

const DAY_FORMAT = new Intl.DateTimeFormat('en-GB', {
	day: 'numeric',
	month: 'short',
	timeZone: 'UTC'
});

/** A date as the list shows it: "18 Oct". Reads the day as written, with no time zone shift. */
export function formatItemDate(date: string): string {
	const [year, month, day] = date.split('-').map(Number);
	const when = new Date(0);
	when.setUTCFullYear(year, month - 1, day);
	return DAY_FORMAT.format(when);
}

/** The dialog's line on how often an item was added: "Added once", "Added 5 times". */
export function addedLabel(count: number): string {
	return count === 1 ? 'Added once' : `Added ${count} times`;
}

/**
 * The dialog's line on when an item was last added, in the browser's local
 * time: "Last added 2026-10-18 14:08". Null when there is no time (items from
 * before the counter) or it is not a valid time.
 */
export function lastAddedLabel(addedAt: string | null): string | null {
	if (addedAt === null) return null;
	const when = new Date(addedAt);
	if (Number.isNaN(when.getTime())) return null;
	const pad = (part: number) => String(part).padStart(2, '0');
	const day = [when.getFullYear(), pad(when.getMonth() + 1), pad(when.getDate())].join('-');
	const time = `${pad(when.getHours())}:${pad(when.getMinutes())}`;
	return `Last added ${day} ${time}`;
}

const SORT_KEY = 'list-app:sort:';

/**
 * The item sort of one list (a choice of `ITEM_SORTS`). A personal setting,
 * saved in this browser only. Name A–Z when nothing valid is saved.
 */
export function loadItemSort(listUid: string, storage = browserStorage()): ItemSortChoice {
	try {
		return itemSortChoice(storage?.getItem(SORT_KEY + listUid)) ?? ITEM_SORTS[0];
	} catch {
		return ITEM_SORTS[0];
	}
}

/** Saves the item sort of one list by its choice id; does nothing where storage is blocked. */
export function saveItemSort(listUid: string, choiceId: string, storage = browserStorage()): void {
	try {
		storage?.setItem(SORT_KEY + listUid, choiceId);
	} catch {
		// Storage full or blocked: the sort still works until the page is left.
	}
}

/** A quantity after − or +; never below 1, like the server. */
export function stepQuantity(quantity: number, delta: number): number {
	return Math.max(1, quantity + delta);
}

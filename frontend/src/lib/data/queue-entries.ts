// One stored write-queue entry: what the device keeps for an op until the
// server answers it (docs/background/offline-editing-details.md, R10 and R13). Pure functions only;
// storage lives in queue-storage.ts and the queue in write-queue.ts.

import { isRecord } from './snapshot-validate';
import type { Op, SentOp } from './types';

/** The entry format this build writes and reads. A newer number is kept but not sent. */
export const QUEUE_FORMAT = 1;

/** Pending ops older than this (by `at`) are held: sent only when the user says so. */
export const HOLD_MS = 30 * 24 * 60 * 60 * 1000;

/** `signout` waits for the user to choose before sending after sign-in. */
export type EntryState = 'pending' | 'approved' | 'signout';

/**
 * What the device stores per op. Fields are `unknown` because a stored entry may
 * come from another app version or a damaged record; `classifyEntry` checks them.
 */
export interface StoredEntry {
	opId: string;
	/** The op JSON, with `op_id`. */
	op: unknown;
	/** ISO time when the user acted. */
	at: unknown;
	format: unknown;
	state: unknown;
	/** The most recent sign-out hold, if any. Kept after release to detect stale choices. */
	holdId?: unknown;
	/**
	 * Optional, so format 1 stays: true once the request for this op has gone out
	 * (set in storage before it is sent). After a reload the op may already be
	 * applied, so it is shown as uncertain (see RoomStore.opLoaded).
	 */
	sent?: unknown;
}

export function newStoredEntry(op: SentOp, at: string): StoredEntry {
	return { opId: op.op_id, op, at, format: QUEUE_FORMAT, state: 'pending' satisfies EntryState };
}

const str = (value: unknown) => typeof value === 'string';
const num = (value: unknown) => typeof value === 'number' && Number.isFinite(value);
const bool = (value: unknown) => typeof value === 'boolean';
const strs = (value: unknown) => Array.isArray(value) && value.every(str);
const optional =
	(check: (value: unknown) => boolean) =>
	(value: unknown): boolean =>
		value === undefined || check(value);
const nullable =
	(check: (value: unknown) => boolean) =>
	(value: unknown): boolean =>
		value === null || check(value);

type Checks = Record<string, (value: unknown) => boolean>;

/** The fields each op type needs (docs/api.md, "Writing: operations"). */
const FIELDS: Record<Op['type'], Checks> = {
	'room.rename': { name: str },
	'list.create': { name: str, uid: optional(str) },
	'list.rename': { list_uid: str, name: str, base_seq: num },
	'list.delete': { list_uid: str },
	'list.tag_add': { list_uid: str, tag: str },
	'list.tag_remove': { list_uid: str, tag: str },
	'list.tag_settings': {
		list_uid: str,
		mode: optional(str),
		show_on_items: optional(bool),
		only_item_tags: optional(bool)
	},
	'list.tag_color': { list_uid: str, tag: str, color: nullable(num) },
	'list.tag_rename': { list_uid: str, tag: str, new_tag: str },
	'list.visibility': {
		list_uid: str,
		mode: optional(str),
		age_days: optional(num),
		recent_count: optional(num)
	},
	'item.add': { list_uid: str, name: str, uid: optional(str) },
	'item.set_done': { list_uid: str, item_uid: str, done: bool, base_seq: optional(num) },
	'item.quantity_delta': { list_uid: str, item_uid: str, delta: num },
	'item.edit': {
		list_uid: str,
		item_uid: str,
		name: str,
		description: str,
		quantity: optional(nullable(num)),
		date: optional(nullable(str)),
		due_time: optional(nullable(str)),
		due_timezone: optional(nullable(str)),
		base_seq: num
	},
	'item.toggle_tag': { list_uid: str, item_uid: str, tag: str, active: optional(bool) },
	'item.delete': { list_uid: str, item_uid: str },
	'item.restore': {
		list_uid: str,
		uid: optional(str),
		name: str,
		done: bool,
		tags: strs,
		description: str,
		quantity: num,
		completed_at: nullable(str),
		date: optional(nullable(str)),
		due_time: optional(nullable(str)),
		due_timezone: optional(nullable(str)),
		add_count: optional(num),
		added_at: optional(nullable(str)),
		pictures: optional(strs)
	}
};

/** True when `value` is an op this build knows how to send. */
export function isSentOp(value: unknown): value is SentOp {
	if (!isRecord(value) || !str(value.op_id) || value.op_id === '') return false;
	const type = value.type;
	if (typeof type !== 'string' || !Object.hasOwn(FIELDS, type)) return false;
	return Object.entries(FIELDS[type as Op['type']]).every(([name, check]) => check(value[name]));
}

export type UnreadableReason = 'newer_format' | 'invalid';

export type Verdict =
	| { kind: 'ready'; op: SentOp }
	| { kind: 'held'; op: SentOp; at: string | null }
	| { kind: 'signout_held'; op: SentOp; at: string | null }
	| { kind: 'unreadable'; reason: UnreadableReason };

/**
 * Decides what the queue does with one entry. `now` is epoch milliseconds.
 * - Unknown format: unreadable (a newer app wrote it), kept, not sent.
 * - Op fails validation, or unknown state: unreadable, kept, not sent.
 * - Pending and older than 30 days, or with no usable `at`: held.
 */
export function classifyEntry(entry: StoredEntry, now: number): Verdict {
	if (entry.format !== QUEUE_FORMAT) {
		const newer = typeof entry.format === 'number' && entry.format > QUEUE_FORMAT;
		return { kind: 'unreadable', reason: newer ? 'newer_format' : 'invalid' };
	}
	if (!isSentOp(entry.op) || entry.op.op_id !== entry.opId) {
		return { kind: 'unreadable', reason: 'invalid' };
	}
	if (entry.state !== 'pending' && entry.state !== 'approved' && entry.state !== 'signout') {
		return { kind: 'unreadable', reason: 'invalid' };
	}
	const at = str(entry.at) ? (entry.at as string) : null;
	if (entry.state === 'signout') return { kind: 'signout_held', op: entry.op, at };
	if (entry.state === 'approved') return { kind: 'ready', op: entry.op };
	const time = at === null ? NaN : Date.parse(at);
	// `!(… <= …)` also holds an unparsable time.
	if (!(now - time <= HOLD_MS)) return { kind: 'held', op: entry.op, at };
	return { kind: 'ready', op: entry.op };
}

export interface HeldOp {
	opId: string;
	at: string | null;
	op: SentOp;
}

export interface UnreadableOp {
	opId: string;
	at: string | null;
	format: unknown;
	reason: UnreadableReason;
}

/** What the room shows: counts and lists, computed from the stored entries. */
export interface QueueSnapshot {
	/** Every stored entry, including held and unreadable ones. */
	waiting: number;
	held: HeldOp[];
	signoutHeld: HeldOp[];
	unreadable: UnreadableOp[];
	/** False when entries live only in memory (no IndexedDB, or it failed). */
	durable: boolean;
}

export function summarizeEntries(
	entries: readonly StoredEntry[],
	now: number,
	durable: boolean
): QueueSnapshot {
	const held: HeldOp[] = [];
	const signoutHeld: HeldOp[] = [];
	const unreadable: UnreadableOp[] = [];
	for (const entry of entries) {
		const verdict = classifyEntry(entry, now);
		const at = str(entry.at) ? (entry.at as string) : null;
		if (verdict.kind === 'held') held.push({ opId: entry.opId, at, op: verdict.op });
		else if (verdict.kind === 'signout_held')
			signoutHeld.push({ opId: entry.opId, at, op: verdict.op });
		else if (verdict.kind === 'unreadable') {
			unreadable.push({ opId: entry.opId, at, format: entry.format, reason: verdict.reason });
		}
	}
	return { waiting: entries.length, held, signoutHeld, unreadable, durable };
}

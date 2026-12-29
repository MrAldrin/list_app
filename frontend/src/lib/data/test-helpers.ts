// Shared fakes for the data layer tests. Not used by the app.

import { vi } from 'vitest';
import type { EventSourceLike } from './events';
import type { QueueHost } from './write-queue';
import type { RoomApi } from './index';
import type { Feed, Item, List, OpResponse, Room, SentOp } from './types';

/** Deadline for polling waits. Long enough for a loaded machine, short enough to fail fast. */
export const WAIT_TIMEOUT_MS = 5_000;

/** Poll often enough to observe timer-driven IndexedDB work without a 50 ms gap. */
const WAIT_INTERVAL_MS = 2;

export const ROOM: Room = { slug: 'home-ab12cd', name: 'Home' };

let counter = 0;
function uid(prefix: string): string {
	counter += 1;
	return `${prefix}-${String(counter).padStart(4, '0')}`;
}

export function makeList(overrides: Partial<List> = {}): List {
	return {
		uid: uid('list'),
		slug: 'groceries-1a2b3c',
		name: 'Groceries',
		tags: [],
		hide_done: { mode: 'off', age_days: 7, recent_count: 10 },
		tag_settings: { mode: 'multi', show_on_items: true, only_item_tags: false, colors: {} },
		changed_seq: 1,
		...overrides
	};
}

export function makeItem(listUid: string, overrides: Partial<Item> = {}): Item {
	return {
		uid: uid('item'),
		list_uid: listUid,
		name: 'milk',
		done: false,
		completed_at: null,
		quantity: 1,
		description: '',
		date: null,
		due_time: null,
		due_timezone: null,
		due_at: null,
		tags: [],
		add_count: 1,
		added_at: null,
		pictures: [],
		changed_seq: 1,
		...overrides
	};
}

export function makeFeed(overrides: Partial<Feed> = {}): Feed {
	return {
		seq: 1,
		full: false,
		room: ROOM,
		lists: [],
		items: [],
		deletions: [],
		...overrides
	};
}

export function applied(op: SentOp, seq: number, result: Record<string, unknown> = {}): OpResponse {
	return { op_id: op.op_id, status: 'applied', result, seq };
}

export interface Deferred<T> {
	promise: Promise<T>;
	resolve: (value: T) => void;
	reject: (error: unknown) => void;
}

export function deferred<T>(): Deferred<T> {
	let resolve!: (value: T) => void;
	let reject!: (error: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

/** Lets pending promise callbacks run. */
export async function settle(rounds = 40): Promise<void> {
	for (let round = 0; round < rounds; round += 1) await Promise.resolve();
}

/** A fake `EventSource`: tests fire its events by hand. */
export class FakeEventSource implements EventSourceLike {
	static instances: FakeEventSource[] = [];

	readonly url: string;
	readyState = 0;
	closed = false;
	#listeners = new Map<string, ((event: Event) => void)[]>();

	constructor(url: string) {
		this.url = url;
		FakeEventSource.instances.push(this);
	}

	static get last(): FakeEventSource {
		return FakeEventSource.instances[FakeEventSource.instances.length - 1];
	}

	static reset(): void {
		FakeEventSource.instances = [];
	}

	addEventListener(type: string, listener: (event: Event) => void): void {
		this.#listeners.set(type, [...(this.#listeners.get(type) ?? []), listener]);
	}

	close(): void {
		this.closed = true;
		this.readyState = 2;
	}

	open(): void {
		this.readyState = 1;
		this.#fire('open', new Event('open'));
	}

	seq(seq: number): void {
		this.#fire('seq', new MessageEvent('seq', { data: JSON.stringify({ seq }) }));
	}

	revoked(): void {
		this.#fire('revoked', new MessageEvent('revoked', { data: '{}' }));
	}

	/** A dropped connection: `reconnecting` true means the browser retries itself. */
	fail(reconnecting: boolean): void {
		this.readyState = reconnecting ? 0 : 2;
		this.#fire('error', new Event('error'));
	}

	#fire(type: string, event: Event): void {
		for (const listener of this.#listeners.get(type) ?? []) listener(event);
	}
}

/** A fake visibility target for the live-updates `visibilitychange` handling. */
export class FakeVisibility {
	visibilityState: DocumentVisibilityState = 'visible';
	#listeners: (() => void)[] = [];

	addEventListener(_type: string, listener: () => void): void {
		this.#listeners.push(listener);
	}

	removeEventListener(_type: string, listener: () => void): void {
		this.#listeners = this.#listeners.filter((existing) => existing !== listener);
	}

	set(state: DocumentVisibilityState): void {
		this.visibilityState = state;
		for (const listener of this.#listeners) listener();
	}
}

/** A JSON answer, as the server sends it. */
export function json(status: number, body: unknown): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'Content-Type': 'application/json' }
	});
}

/** A fake fetch that answers each call with the next response; it throws when none is left. */
export function fakeFetch(...responses: (Response | Error)[]) {
	return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
		void input;
		void init;
		const next = responses.shift();
		if (!next) throw new Error('no more answers');
		if (next instanceof Error) throw next;
		return next;
	});
}

/** An in-memory `Storage`, for the localStorage helpers. */
export function memoryStorage(initial: Record<string, string> = {}): Storage {
	const data = new Map(Object.entries(initial));
	return {
		getItem: (key: string) => data.get(key) ?? null,
		setItem: (key: string, value: string) => void data.set(key, value),
		removeItem: (key: string) => void data.delete(key),
		clear: () => data.clear(),
		key: (index: number) => [...data.keys()][index] ?? null,
		get length() {
			return data.size;
		}
	};
}

/** A fake server: each `sendOp` call waits until the test answers it. */
export function fakeSender() {
	const calls: { op: SentOp; answer: Deferred<OpResponse> }[] = [];
	return {
		calls,
		sendOp: vi.fn((_slug: string, sent: SentOp) => {
			const answer = deferred<OpResponse>();
			calls.push({ op: sent, answer });
			return answer.promise;
		})
	};
}

export function fakeHost() {
	return {
		opQueued: vi.fn(),
		opSending: vi.fn(),
		opSettled: vi.fn(),
		opFailed: vi.fn(),
		opUnanswered: vi.fn(),
		authRequired: vi.fn(),
		opLoaded: vi.fn(),
		opDiscarded: vi.fn(),
		opsRewritten: vi.fn(),
		knownSeq: vi.fn(() => undefined)
	} satisfies QueueHost;
}

/** The picture calls of a share link's client, for tests that make their own. */
export const sharePictures = {
	sharePictureUrl: (token: string, picture: string) => `/api/v1/share/${token}/pictures/${picture}`,
	shareLinkPictureUrl: (token: string, item: string, link: string) =>
		`/api/v1/share/${token}/items/${item}/link-picture?url=${encodeURIComponent(link)}`,
	addPicture: async () => undefined,
	deletePicture: async () => undefined
};

/**
 * A scripted room API. Tests override only the methods they answer; the rest
 * return harmless defaults. Mock methods stay typed, so tests can call
 * `.mockRejectedValue(...)` on them.
 */
export function fakeRoomApi<T extends Partial<RoomApi>>(overrides: T = {} as T) {
	const defaults = {
		changes: vi.fn(async (...args: Parameters<RoomApi['changes']>): Promise<Feed> =>
			makeFeed({ seq: args[1] })
		),
		sendOp: vi.fn<RoomApi['sendOp']>(async () => ({
			op_id: 'unexpected',
			status: 'applied',
			result: {},
			seq: 6
		})),
		login: vi.fn(async () => ROOM),
		logout: vi.fn(async () => undefined),
		whoAmI: vi.fn(async () => ROOM),
		changePassword: vi.fn(async () => ROOM),
		deleteRoom: vi.fn(async () => undefined),
		shareLink: vi.fn(async () => ({ token: 'share-token' })),
		resetShareLink: vi.fn(async () => ({ token: 'new-token' })),
		pictureUrl: (slug: string, picture: string) => `/api/v1/rooms/${slug}/pictures/${picture}`,
		linkPictureUrl: (slug: string, item: string, link: string) =>
			`/api/v1/rooms/${slug}/items/${item}/link-picture?url=${encodeURIComponent(link)}`,
		addPicture: vi.fn(async () => undefined),
		deletePicture: vi.fn(async () => undefined),
		eventsUrl: (slug: string) => `/api/v1/rooms/${slug}/events`
	} satisfies RoomApi;
	return { ...defaults, ...overrides };
}

/** Polls until `check` is true. IndexedDB runs on timers, so tests wait for a state. */
export async function waitUntil(check: () => boolean, label: string): Promise<void> {
	await waitFor(() => {
		if (!check()) throw new Error(`Timed out waiting for ${label}`);
	});
}

/**
 * Polls an assertion until it passes. The deadline is explicit: vitest's default
 * of 1 s is too short when the suite runs in parallel with other work.
 */
export function waitFor<T>(callback: () => T | Promise<T>): Promise<T> {
	return vi.waitFor(callback, { timeout: WAIT_TIMEOUT_MS, interval: WAIT_INTERVAL_MS });
}

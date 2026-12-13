import { IDBFactory } from 'fake-indexeddb';
import { vi } from 'vitest';
import { RoomHandle, type RoomApi } from './index';
import { FakeEventSource, fakeRoomApi, makeFeed, makeItem, makeList, ROOM } from './test-helpers';
import type { Feed } from './types';
import { createSnapshotStore, type SnapshotStore } from './snapshot-store';
import type { SessionLockManager } from './session-transition';
import { type QueueStorage } from './queue-storage';

export const list = makeList({ uid: 'saved-list' });
export const item = makeItem(list.uid, { uid: 'saved-item', name: 'milk' });
export const feed = makeFeed({ seq: 5, full: true, lists: [list], items: [item] });
let databaseCounter = 0;

export function nextDatabaseName(prefix: string): string {
	return `${prefix}-${++databaseCounter}`;
}

export function snapshots(): SnapshotStore {
	return createSnapshotStore({
		indexedDB: new IDBFactory(),
		databaseName: nextDatabaseName('offline-integration'),
		channel: null,
		now: () => new Date('2026-10-06T18:00:00.000Z')
	});
}

export function fakeApi(changes: () => Promise<Feed> = async () => feed) {
	return fakeRoomApi({ changes: vi.fn<RoomApi['changes']>(changes) });
}

export function handle(
	api: RoomApi,
	storage: SnapshotStore,
	extra: {
		hydrateSavedView?: boolean;
		connectivity?: Pick<Window, 'addEventListener' | 'removeEventListener'> | null;
		sessionLocks?: SessionLockManager | null;
		queueStorage?: QueueStorage;
	} = {}
) {
	const room = new RoomHandle(ROOM.slug, {
		api,
		snapshotStore: storage,
		sessionLocks: extra.sessionLocks === undefined ? serialLocks() : extra.sessionLocks,
		hydrateSavedView: extra.hydrateSavedView,
		createEventSource: (url) => new FakeEventSource(url),
		visibility: null,
		online: extra.connectivity ?? null,
		queueStorage: extra.queueStorage
	});
	room.retain();
	return room;
}

class SerialTestLocks {
	readonly #tails = new Map<string, Promise<void>>();

	request = async <T>(
		name: string,
		_options: LockOptions,
		callback: () => Promise<T>
	): Promise<T> => {
		const previous = this.#tails.get(name) ?? Promise.resolve();
		let unlock!: () => void;
		const hold = new Promise<void>((resolve) => (unlock = resolve));
		const tail = previous.then(() => hold);
		this.#tails.set(name, tail);
		await previous;
		try {
			return await callback();
		} finally {
			unlock();
			if (this.#tails.get(name) === tail) this.#tails.delete(name);
		}
	};
}

export function serialLocks(): SessionLockManager {
	return new SerialTestLocks() as unknown as SessionLockManager;
}

export function fakeConnectivity() {
	const listeners = new Map<string, () => void>();
	return {
		target: {
			addEventListener: (type: string, listener: () => void) => listeners.set(type, listener),
			removeEventListener: (type: string) => listeners.delete(type)
		} as unknown as Pick<Window, 'addEventListener' | 'removeEventListener'>,
		emit: (type: 'online' | 'offline') => listeners.get(type)?.()
	};
}

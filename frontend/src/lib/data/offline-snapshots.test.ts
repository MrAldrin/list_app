import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it, vi } from 'vitest';
import { RoomHandle } from './index';
import {
	applied,
	deferred,
	FakeEventSource,
	fakeRoomApi,
	makeFeed,
	makeItem,
	makeList,
	ROOM,
	settle,
	waitFor
} from './test-helpers';
import { ApiError, NetworkError } from './types';
import type { Feed, OpResponse, SentOp } from './types';
import { type SnapshotStore } from './snapshot-store';
import type { SessionLockManager } from './session-transition';
import { createQueueStorage } from './queue-storage';
import { list, item, feed, snapshots, fakeApi, handle } from './offline-test-helpers';

describe('saved room data integration', () => {
	it('does not send after the real handle has completed its failed offline access check', async () => {
		const list = makeList();
		const milk = makeItem(list.uid);
		const api = fakeRoomApi();
		api.changes.mockResolvedValue(makeFeed({ full: true, lists: [list], items: [milk] }));
		const storage = createQueueStorage(`room:${ROOM.slug}`, { indexedDB: new IDBFactory() });
		const readStarted = deferred<void>();
		const releaseRead = deferred<void>();
		const pumpFinished = deferred<void>();
		const sendAttempted = deferred<void>();
		const connectivity = new EventTarget();
		let stream: FakeEventSource | undefined;
		let heldRead = false;
		const read = storage.read.bind(storage);
		const readSpy = vi.spyOn(storage, 'read').mockImplementation(async () => {
			// The first stream is created after access/feed/load succeed and the
			// initial empty pump starts. Hold that pump's read, not initialization.
			if (stream && !heldRead) {
				heldRead = true;
				readStarted.resolve();
				await releaseRead.promise;
			}
			return read();
		});
		const locks = {
			request: async <T>(name: string, _options: LockOptions, run: () => Promise<T>) => {
				try {
					return await run();
				} finally {
					if (name.startsWith('listr:queue:')) pumpFinished.resolve();
				}
			}
		} as SessionLockManager;
		const room = new RoomHandle(ROOM.slug, {
			api,
			queueStorage: storage,
			snapshotStore: null,
			sessionLocks: locks,
			visibility: null,
			online: connectivity,
			createEventSource: (url) => (stream = new FakeEventSource(url))
		});
		room.retain();
		try {
			await readStarted.promise;
			expect(room.store.canWrite).toBe(true);
			api.whoAmI.mockRejectedValue(new NetworkError());
			api.changes.mockRejectedValue(new NetworkError());
			api.sendOp.mockImplementation(async () => {
				sendAttempted.resolve();
				throw new NetworkError();
			});
			connectivity.dispatchEvent(new Event('offline'));
			await waitFor(() => expect(room.store.unreachable).toBe(true));
			expect(room.store.canWrite).toBe(false);
			expect(room.store.canEdit).toBe(true);
			await room.changeQuantity(milk, 1);
			expect(api.sendOp).not.toHaveBeenCalled();
			releaseRead.resolve();
			// Either the paused pump ends correctly, or an unwanted send starts.
			await Promise.race([pumpFinished.promise, sendAttempted.promise]);
			expect(room.store.unreachable).toBe(true);
			expect(room.store.canWrite).toBe(false);
			expect(api.sendOp).not.toHaveBeenCalled();
		} finally {
			releaseRead.resolve();
			room.release();
			// Let the actual pump finish its existing NetworkError backoff. Do not
			// change its delay, add a wait, or leave a running job behind.
			await pumpFinished.promise;
			readSpy.mockRestore();
		}
	});

	it('persists authorized committed data, hydrates it read-only, and blocks every shared mutation', async () => {
		const storage = snapshots();
		const onlineApi = fakeApi();
		const online = handle(onlineApi, storage);
		await settle();
		await waitFor(async () => {
			const saved = await storage.read({ kind: 'room', slug: ROOM.slug });
			expect(saved.ok && saved.value?.seq).toBe(5);
		});
		await waitFor(() => expect(online.store.canWrite).toBe(true));
		online.release();

		const offlineApi = fakeApi(async () => {
			throw new NetworkError();
		});
		offlineApi.whoAmI.mockRejectedValue(new NetworkError());
		const offline = handle(offlineApi, storage, { hydrateSavedView: true });
		await waitFor(() => expect(offlineApi.whoAmI).toHaveBeenCalledTimes(1));
		await settle();
		expect(offline.store.lists).toEqual([list]);
		expect(offline.store.itemsOf(list.uid)).toEqual([item]);
		expect(offline.store.savedAt).toBe('2026-10-06T18:00:00.000Z');
		expect(offline.store.readOnly).toBe(true);

		// The actions that need a connection stay refused, and nothing is sent.
		const refused = await Promise.all([
			offline.createList('new'),
			offline.changePassword('old', 'new'),
			offline.deleteRoom('password'),
			offline.resetShareLink(list)
		]);
		expect(refused.every((result) => !result.ok && result.code === 'read_only')).toBe(true);
		expect(offlineApi.changePassword).not.toHaveBeenCalled();
		expect(offlineApi.deleteRoom).not.toHaveBeenCalled();
		expect(offlineApi.resetShareLink).not.toHaveBeenCalled();

		// Edits are queued at once and shown; they go out only when online again.
		const edits = await Promise.all([
			offline.renameRoom('new'),
			offline.renameList(list, 'new'),
			offline.addListTag(list, 'new'),
			offline.removeListTag(list, 'Lidl'),
			offline.setVisibility(list, { mode: 'all' }),
			offline.addItem(list, 'bread'),
			offline.setDone(item, true),
			offline.changeQuantity(item, 1),
			offline.editItem(item, { name: 'milk', description: 'cold' }),
			offline.toggleItemTag(item, 'new'),
			offline.deleteItem(item),
			offline.restoreItem(item.uid),
			offline.deleteList(list)
		]);
		expect(edits.every((result) => result.ok)).toBe(true);
		expect(edits[5]).toMatchObject({ ok: true, pending: true });
		expect(offlineApi.sendOp).not.toHaveBeenCalled();
		expect(offline.queuedOps).toHaveLength(13);
		expect(offline.store.room?.name).toBe('new');
		expect(offline.store.lists).toEqual([]);
		offline.release();
		storage.close();
	});

	it('saves committed server state rather than an optimistic overlay', async () => {
		const storage = snapshots();
		const api = fakeApi();
		const answer = deferred<OpResponse>();
		const sent: SentOp[] = [];
		api.sendOp.mockImplementation(async (_slug, op) => {
			sent.push(op);
			return answer.promise;
		});
		const room = handle(api, storage);
		await waitFor(() => expect(room.store.canWrite).toBe(true));
		const change = room.setDone(item, true);
		await waitFor(() => expect(sent).toHaveLength(1));
		expect(room.store.item(item.uid)?.done).toBe(true);
		const beforeAnswer = await storage.read({ kind: 'room', slug: ROOM.slug });
		expect(beforeAnswer).toMatchObject({
			ok: true,
			value: { seq: 5, items: [{ uid: item.uid, done: false }] }
		});

		const changedItem = {
			...item,
			done: true,
			completed_at: '2026-10-06T18:00:00.000Z',
			changed_seq: 6
		};
		api.changes.mockResolvedValueOnce(
			makeFeed({ seq: 6, full: true, lists: [list], items: [changedItem] })
		);
		answer.resolve(applied(sent[0], 6));
		await change;
		await waitFor(async () => {
			const saved = await storage.read({ kind: 'room', slug: ROOM.slug });
			expect(saved.ok && saved.value?.seq).toBe(6);
		});
		room.release();
		storage.close();
	});

	it('does not hydrate snapshots by default and clears a snapshot after confirmed 401', async () => {
		const storage = snapshots();
		const online = handle(fakeApi(), storage);
		await settle();
		await waitFor(async () => {
			const saved = await storage.read({ kind: 'room', slug: ROOM.slug });
			expect(saved.ok && saved.value).toBeTruthy();
		});
		online.release();

		const defaultApi = fakeApi(async () => {
			throw new NetworkError();
		});
		defaultApi.whoAmI.mockRejectedValue(new NetworkError());
		const defaultView = handle(defaultApi, storage);
		await waitFor(() => expect(defaultApi.whoAmI).toHaveBeenCalledTimes(1));
		expect(defaultView.store.lists).toEqual([]);
		expect(defaultView.store.canWrite).toBe(false);
		defaultView.release();

		const revokedApi = fakeApi();
		revokedApi.whoAmI.mockRejectedValue(
			new ApiError(401, 'not_authenticated', 'Sign in to this room.')
		);
		const revoked = handle(revokedApi, storage, { hydrateSavedView: true });
		await waitFor(() => expect(revokedApi.whoAmI).toHaveBeenCalledTimes(1));
		await settle();
		expect(revoked.store.lists).toEqual([]);
		await waitFor(async () => {
			const saved = await storage.read({ kind: 'room', slug: ROOM.slug });
			expect(saved.ok && saved.value).toBeNull();
		});
		revoked.release();
		storage.close();
	});

	it('rejects a late feed after local clear without reapplying or persisting it', async () => {
		const storage = snapshots();
		let resolveFeed!: (value: Feed) => void;
		const pendingFeed = new Promise<Feed>((resolve) => (resolveFeed = resolve));
		const api = fakeApi(() => pendingFeed);
		const room = handle(api, storage, { sessionLocks: null });
		await waitFor(() => expect(api.changes).toHaveBeenCalledTimes(1));

		expect(await room.logout()).toMatchObject({ ok: false, code: 'server_logout_pending' });
		resolveFeed(feed);
		await settle();
		expect(room.store.lists).toEqual([]);
		expect(room.store.canWrite).toBe(false);
		const saved = await storage.read({ kind: 'room', slug: ROOM.slug });
		expect(saved).toMatchObject({ ok: false, reason: 'signed_out' });
		room.release();
		storage.close();
	});
});

describe('unavailable snapshot state', () => {
	it('keeps authorized online writes working but blocks sign-in when pending sign-out state is unreadable', async () => {
		const storage = {
			generation: vi.fn(async () => ({ ok: false as const, reason: 'unavailable' as const })),
			pendingServerLogouts: vi.fn(async () => ({
				ok: false as const,
				reason: 'unavailable' as const
			})),
			prune: vi.fn(async () => ({ ok: true as const, value: 0 })),
			onClear: vi.fn(() => () => {})
		} as unknown as SnapshotStore;
		const api = fakeApi();
		const room = new RoomHandle(ROOM.slug, {
			api,
			snapshotStore: storage,
			sessionLocks: null,
			createEventSource: (url) => new FakeEventSource(url),
			visibility: null,
			online: null
		});
		room.retain();
		await waitFor(() => expect(room.store.canWrite).toBe(true));
		const write = room.addListTag(list, 'online');
		await waitFor(() => expect(api.sendOp).toHaveBeenCalledTimes(1));
		await write;
		await waitFor(() => expect(room.store.canWrite).toBe(true));
		expect(room.store.snapshotWarning).toBeTruthy();

		const signin = await room.login('secret');
		expect(signin).toMatchObject({ ok: false, code: 'session_transition_unavailable' });
		expect(api.login).not.toHaveBeenCalled();
		room.release();
	});
});

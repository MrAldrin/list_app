import { describe, expect, it, vi } from 'vitest';
import { RoomHandle } from './index';
import { ShareApi } from './share';
import {
	applied,
	deferred,
	FakeEventSource,
	makeFeed,
	makeItem,
	makeList,
	ROOM,
	settle,
	waitFor,
	sharePictures
} from './test-helpers';
import { ApiError, NetworkError } from './types';
import type { Feed, OpResponse, SentOp } from './types';
import { type SnapshotStore } from './snapshot-store';
import { list, snapshots, fakeApi, handle } from './offline-test-helpers';

function sharedMemorySnapshots(): SnapshotStore {
	const listeners = new Set<
		(hint: { identity: { kind: 'room'; slug: string }; generation: number }) => void
	>();
	let generation = 0;
	return {
		generation: async (identity: { kind: 'room'; slug: string }) => ({
			ok: true as const,
			value: { identityKey: `room:${identity.slug}`, generation }
		}),
		read: async () => ({ ok: true as const, value: null }),
		save: async () => ({ ok: false as const, reason: 'unavailable' as const }),
		clear: async (identity: { kind: 'room'; slug: string }) => {
			generation += 1;
			for (const listener of listeners) listener({ identity, generation });
			return { ok: true as const, value: undefined };
		},
		localSignOut: async (identity: { kind: 'room'; slug: string }) => {
			generation += 1;
			for (const listener of listeners) listener({ identity, generation });
			return { ok: true as const, value: undefined };
		},
		prune: async () => ({ ok: true as const, value: 0 }),
		pendingServerLogouts: async () => ({ ok: true as const, value: [] }),
		acknowledgeServerLogout: async () => ({ ok: true as const, value: undefined }),
		clearSignOutAfterSignIn: async () => ({ ok: true as const, value: undefined }),
		lastRoom: async () => ({ ok: true as const, value: null }),
		onClear: (
			listener: (hint: { identity: { kind: 'room'; slug: string }; generation: number }) => void
		) => {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		close: () => listeners.clear()
	} as unknown as SnapshotStore;
}

describe('share snapshot privacy', () => {
	it('strips member-room metadata from saved and hydrated share views', async () => {
		const storage = snapshots();
		const token = 's'.repeat(43);
		const sharedList = makeList({ uid: 'public-list', slug: '' });
		const sharedItem = makeItem(sharedList.uid, { uid: 'public-item' });
		const memberFeed = makeFeed({
			seq: 8,
			full: true,
			room: ROOM,
			lists: [sharedList],
			items: [sharedItem]
		});
		const shareSend = vi.fn(async (): Promise<OpResponse> => ({
			op_id: 'unused',
			status: 'applied',
			result: {},
			seq: 8
		}));
		const shareUrl = (value: string) => `/api/v1/share/${value}/events`;
		const reset = vi.fn(async () => ({ token: 'replacement' }));
		const onlineApi = new ShareApi({
			shareChanges: vi.fn(async () => memberFeed),
			sendShareOp: shareSend,
			...sharePictures,
			shareEventsUrl: shareUrl,
			resetShareLink: reset
		});
		const online = new RoomHandle(token, {
			api: onlineApi,
			snapshotStore: storage,
			sessionLocks: null,
			createEventSource: (url) => new FakeEventSource(url),
			visibility: null,
			online: null
		});
		online.retain();
		await waitFor(() => expect(online.store.canWrite).toBe(true));
		expect(online.store.room).toEqual(ROOM);
		const saved = await storage.read({ kind: 'share', token });
		expect(saved).toMatchObject({ ok: true, value: { room: null, lists: [sharedList] } });
		online.release();

		const offlineChanges = vi.fn(async () => {
			throw new NetworkError();
		});
		const offlineApi = new ShareApi({
			shareChanges: offlineChanges,
			sendShareOp: shareSend,
			...sharePictures,
			shareEventsUrl: shareUrl,
			resetShareLink: reset
		});
		const offline = new RoomHandle(token, {
			api: offlineApi,
			snapshotStore: storage,
			sessionLocks: null,
			hydrateSavedView: true,
			createEventSource: (url) => new FakeEventSource(url),
			visibility: null,
			online: null
		});
		offline.retain();
		await waitFor(() => expect(offlineChanges).toHaveBeenCalledTimes(1));
		await settle();
		expect(offline.store.lists).toEqual([sharedList]);
		expect(offline.store.itemsOf(sharedList.uid)).toEqual([sharedItem]);
		expect(offline.store.room).toBeNull();
		expect(offline.store.canWrite).toBe(false);
		offline.release();
		storage.close();
	});
});

describe('room membership versus share access', () => {
	it('does not reapply a pre-reset feed with stale room membership', async () => {
		const storage = snapshots();
		const token = 'r'.repeat(43);
		const sharedList = makeList({ uid: 'member-list', slug: '' });
		const memberFeed = makeFeed({ seq: 8, full: true, room: ROOM, lists: [sharedList] });
		const oldFeed = deferred<Feed>();
		const changes = vi
			.fn()
			.mockResolvedValueOnce(memberFeed)
			.mockReturnValueOnce(oldFeed.promise)
			.mockResolvedValue(makeFeed({ seq: 9, full: true, room: null, lists: [sharedList] }));
		const api = new ShareApi({
			shareChanges: changes,
			sendShareOp: vi.fn(),
			...sharePictures,
			shareEventsUrl: (value) => `/api/v1/share/${value}/events`,
			resetShareLink: vi.fn(async () => {
				throw new ApiError(401, 'not_authenticated', 'Sign in to this room.');
			})
		});
		const share = new RoomHandle(token, {
			api,
			snapshotStore: storage,
			sessionLocks: null,
			createEventSource: (url) => new FakeEventSource(url),
			visibility: null,
			online: null
		});
		share.retain();
		await waitFor(() => expect(share.store.canWrite).toBe(true));
		const refreshing = share.store.refresh();
		await waitFor(() => expect(changes).toHaveBeenCalledTimes(2));
		expect(await share.resetShareLink(sharedList)).toMatchObject({
			ok: false,
			code: 'not_authenticated'
		});
		oldFeed.resolve({ ...memberFeed, seq: 9 });
		expect(await refreshing).toBe(false);
		await waitFor(() => expect(share.store.canWrite).toBe(true));
		expect(share.store.room).toBeNull();
		expect(await storage.read({ kind: 'share', token })).toMatchObject({
			ok: true,
			value: { room: null, seq: 9 }
		});
		share.release();
		storage.close();
	});
	it('settles an in-flight share edit after member reset 401 and refreshes without member privileges', async () => {
		const storage = snapshots();
		const token = 'q'.repeat(43);
		const sharedList = makeList({ uid: 'share-list', slug: '' });
		const sharedItem = makeItem(sharedList.uid, { uid: 'share-item' });
		const memberFeed = makeFeed({
			seq: 8,
			full: true,
			room: ROOM,
			lists: [sharedList],
			items: [sharedItem]
		});
		const publicFeed = makeFeed({
			seq: 9,
			full: true,
			room: null,
			lists: [sharedList],
			items: [{ ...sharedItem, done: true, changed_seq: 9, completed_at: '2026-10-06T18:00:00Z' }]
		});
		const changes = vi.fn().mockResolvedValueOnce(memberFeed).mockResolvedValue(publicFeed);
		const answer = deferred<OpResponse>();
		const sendShareOp = vi.fn(async (_token: string, op: SentOp) =>
			sendShareOp.mock.calls.length === 1 ? answer.promise : applied(op, 9)
		);
		const reset = vi.fn(async () => {
			throw new ApiError(401, 'not_authenticated', 'Sign in to this room.');
		});
		const api = new ShareApi({
			shareChanges: changes,
			sendShareOp,
			...sharePictures,
			shareEventsUrl: (value) => `/api/v1/share/${value}/events`,
			resetShareLink: reset
		});
		const share = new RoomHandle(token, {
			api,
			snapshotStore: storage,
			sessionLocks: null,
			createEventSource: (url) => new FakeEventSource(url),
			visibility: null,
			online: null
		});
		share.retain();
		await waitFor(() => expect(share.store.canWrite).toBe(true));
		const action = share.setDone(sharedItem, true);
		await waitFor(() => expect(sendShareOp).toHaveBeenCalledTimes(1));
		expect(share.store.queued).toBe(1);
		expect(await share.resetShareLink(sharedList)).toMatchObject({
			ok: false,
			code: 'not_authenticated'
		});
		expect(share.store.room).toBeNull();
		expect(share.store.lists).toEqual([sharedList]);
		await settle(); // revalidation now waits on the share op's held refresh
		expect(changes).toHaveBeenCalledTimes(1);
		expect(share.store.canWrite).toBe(false);
		answer.resolve(applied(sendShareOp.mock.calls[0][1], 9));
		expect(await action).toMatchObject({ ok: true });
		await waitFor(() => expect(share.store.canWrite).toBe(true));
		expect(share.store.queued).toBe(0);
		expect(share.store.pendingOps).toEqual([]);
		expect(share.store.room).toBeNull();
		expect(await storage.read({ kind: 'share', token })).toMatchObject({
			ok: true,
			value: { room: null, seq: 9 }
		});
		expect(await share.addListTag(sharedList, 'fresh')).toMatchObject({ ok: true });
		expect(sendShareOp).toHaveBeenCalledTimes(2);
		share.release();
		storage.close();
	});
	it('keeps the public view after room reset returns 401 not_authenticated', async () => {
		const storage = snapshots();
		const token = 'p'.repeat(43);
		const sharedList = makeList({ uid: 'public-list', slug: '' });
		const memberFeed = makeFeed({ seq: 8, full: true, room: ROOM, lists: [sharedList] });
		const publicFeed = { ...memberFeed, room: null };
		const changes = vi.fn().mockResolvedValueOnce(memberFeed).mockResolvedValue(publicFeed);
		const reset = vi.fn(async () => {
			throw new ApiError(401, 'not_authenticated', 'Sign in to this room.');
		});
		const api = new ShareApi({
			shareChanges: changes,
			sendShareOp: vi.fn(),
			...sharePictures,
			shareEventsUrl: (value) => `/api/v1/share/${value}/events`,
			resetShareLink: reset
		});
		const share = new RoomHandle(token, {
			api,
			snapshotStore: storage,
			sessionLocks: null,
			createEventSource: (url) => new FakeEventSource(url),
			visibility: null,
			online: null
		});
		share.retain();
		await waitFor(() => expect(share.store.canWrite).toBe(true));
		expect(share.store.room).toEqual(ROOM);
		expect(await share.resetShareLink(sharedList)).toMatchObject({
			ok: false,
			code: 'not_authenticated'
		});
		expect(share.store.room).toBeNull();
		expect(share.store.lists).toEqual([sharedList]);
		await waitFor(() => expect(changes.mock.calls.length).toBeGreaterThan(1));
		await waitFor(() => expect(share.store.canWrite).toBe(true));
		expect(await storage.read({ kind: 'share', token })).toMatchObject({
			ok: true,
			value: { room: null, lists: [sharedList] }
		});
		expect(await storage.read({ kind: 'room', slug: ROOM.slug })).toMatchObject({
			ok: true,
			value: null
		});
		expect(await share.resetShareLink(sharedList)).toMatchObject({
			ok: false,
			code: 'invalid_request'
		});
		expect(reset).toHaveBeenCalledTimes(1);
		share.release();
		storage.close();
	});
});

describe('cross-handle revocation', () => {
	it('immediately clears another open room handle when access is confirmed revoked', async () => {
		const storage = sharedMemorySnapshots();
		const firstApi = fakeApi();
		const first = handle(firstApi, storage);
		await waitFor(() => expect(first.store.canWrite).toBe(true));
		const secondApi = fakeApi();
		const second = handle(secondApi, storage);
		await waitFor(() => expect(second.store.canWrite).toBe(true));
		secondApi.sendOp.mockRejectedValueOnce(
			new ApiError(401, 'not_authenticated', 'Sign in to this room.')
		);
		const result = second.addListTag(list, 'denied');
		let settled = false;
		void result.then(() => (settled = true));
		await waitFor(() => expect(secondApi.sendOp).toHaveBeenCalledTimes(1));
		await settle();
		expect(first.store.lists).toEqual([]);
		expect(second.store.lists).toEqual([]);
		expect(first.store.canWrite).toBe(false);
		expect(second.store.canWrite).toBe(false);
		expect(settled).toBe(false);
		first.release();
		second.release();
		storage.close();
	});
});

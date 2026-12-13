import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { RoomHandle } from './index';
import {
	applied,
	deferred,
	FakeEventSource,
	makeFeed,
	makeItem,
	makeList,
	ROOM,
	settle,
	waitFor
} from './test-helpers';
import { ApiError, NetworkError } from './types';
import type { Feed, OpResponse, SentOp } from './types';
import { createQueueStorage } from './queue-storage';
import {
	list,
	snapshots,
	fakeApi,
	handle,
	serialLocks,
	fakeConnectivity
} from './offline-test-helpers';

describe('reconnect write gate', () => {
	it('failed revalidation preserves saved editable items for NetworkError and ApiError(503)', async () => {
		const storage = snapshots();
		const savedList = makeList();
		const milk = makeItem(savedList.uid);
		const bread = makeItem(savedList.uid, { name: 'bread' });
		const initial = makeFeed({ seq: 5, full: true, lists: [savedList], items: [milk, bread] });
		const seedApi = fakeApi(async () => initial);
		const seed = handle(seedApi, storage);
		await waitFor(() => expect(seed.store.canWrite).toBe(true));
		await waitFor(() => expect(seed.store.savedAt).toBeTruthy());
		seed.release();
		const connectivity = fakeConnectivity();
		const queue = createQueueStorage(`room:${ROOM.slug}`, { indexedDB: new IDBFactory() });
		const api = fakeApi();
		api.whoAmI.mockRejectedValue(new NetworkError());
		const room = handle(api, storage, {
			hydrateSavedView: true,
			connectivity: connectivity.target,
			queueStorage: queue
		});
		try {
			await waitFor(() => expect(room.store.unreachable).toBe(true));
			expect(room.store.status).toBe('ready');
			expect(room.store.itemsOf(savedList.uid)).toEqual([bread, milk]);
			expect(room.store.canEdit).toBe(true);
			expect(room.store.canWrite).toBe(false);
			expect(await room.setDone(milk, true)).toEqual({ ok: true, result: {} });
			await waitFor(async () => expect(await queue.read()).toHaveLength(1));
			const queued = room.queuedOps[0];
			expect(queued).toMatchObject({
				type: 'item.set_done',
				list_uid: savedList.uid,
				item_uid: milk.uid,
				done: true
			});
			const calls = api.whoAmI.mock.calls.length;
			api.whoAmI.mockRejectedValue(new ApiError(503, 'unavailable', 'Try later.'));
			connectivity.emit('online');
			await waitFor(() => expect(api.whoAmI).toHaveBeenCalledTimes(calls + 1));
			await waitFor(() => expect(room.store.error).toBe('Try later.'));
			expect(room.store.canEdit).toBe(true);
			expect(room.store.canWrite).toBe(false);
			expect(room.store.itemsOf(savedList.uid)).toEqual(
				[bread, { ...milk, done: true }].map((item) =>
					expect.objectContaining({ uid: item.uid, name: item.name, done: item.done })
				)
			);
			expect(await storage.read({ kind: 'room', slug: ROOM.slug })).toMatchObject({
				ok: true,
				value: { seq: 5, lists: [savedList], items: [milk, bread] }
			});
			expect(room.queuedOps).toEqual([queued]);
			expect(api.sendOp).not.toHaveBeenCalled();
			expect(api.changes).not.toHaveBeenCalled();

			const feedAnswer = deferred<Feed>();
			api.whoAmI.mockResolvedValue(ROOM);
			api.changes.mockReturnValueOnce(feedAnswer.promise).mockResolvedValue(
				makeFeed({
					seq: 7,
					full: true,
					lists: [savedList],
					items: [
						{ ...milk, done: true, completed_at: '2026-11-02T12:00:00Z', changed_seq: 7 },
						bread
					]
				})
			);
			api.sendOp.mockImplementation(async (_slug, op) => applied(op, 7, { changed_seq: 7 }));
			connectivity.emit('online');
			await waitFor(() => expect(api.changes).toHaveBeenCalledTimes(1));
			expect(api.sendOp).not.toHaveBeenCalled();
			expect(room.store.canWrite).toBe(false);
			feedAnswer.resolve({ ...initial, seq: 6 });
			await waitFor(() => expect(room.store.pendingOps).toEqual([]));
			await waitFor(() => expect(room.store.canWrite).toBe(true));
			expect(api.sendOp).toHaveBeenCalledExactlyOnceWith(ROOM.slug, queued);
			expect(room.store.item(milk.uid)).toMatchObject({ name: 'milk', done: true, changed_seq: 7 });
			expect(room.store.item(bread.uid)).toEqual(bread);
			expect(await queue.read()).toEqual([]);
			expect(room.store.error).toBeNull();
		} finally {
			room.release();
			storage.close();
		}
	});
	it('treats offline/online signals as hints and waits for successful access plus feed', async () => {
		const storage = snapshots();
		const api = fakeApi();
		const connectivity = fakeConnectivity();
		const room = handle(api, storage, { connectivity: connectivity.target });
		await waitFor(() => expect(room.store.canWrite).toBe(true));

		api.whoAmI.mockRejectedValueOnce(new NetworkError());
		connectivity.emit('offline');
		expect(room.store.canWrite).toBe(false);
		// The offline signal itself runs the check, which fails.
		await waitFor(() => expect(api.whoAmI).toHaveBeenCalledTimes(2));
		await settle();
		expect(room.store.canWrite).toBe(false);
		expect(api.changes).toHaveBeenCalledTimes(1);

		// An online signal is only a hint: a failing check keeps writes blocked.
		api.whoAmI.mockRejectedValueOnce(new NetworkError());
		connectivity.emit('online');
		await waitFor(() => expect(api.whoAmI).toHaveBeenCalledTimes(3));
		await settle();
		expect(room.store.canWrite).toBe(false);

		connectivity.emit('online');
		await waitFor(() => expect(api.changes).toHaveBeenCalledTimes(2));
		await waitFor(() => expect(room.store.canWrite).toBe(true));
		room.release();
		storage.close();
	});

	it('keeps writes blocked until both access and the changes feed refresh', async () => {
		FakeEventSource.reset();
		const storage = snapshots();
		const api = fakeApi();
		const room = handle(api, storage);
		await waitFor(() => expect(room.store.canWrite).toBe(true));
		const stream = FakeEventSource.last;
		stream.open();

		api.whoAmI.mockRejectedValueOnce(new NetworkError());
		stream.fail(true);
		expect(room.store.canWrite).toBe(false);
		stream.open();
		await waitFor(() => expect(api.whoAmI).toHaveBeenCalledTimes(2));
		await settle();
		expect(room.store.canWrite).toBe(false);
		expect(api.changes).toHaveBeenCalledTimes(1);

		stream.fail(true);
		stream.open();
		await waitFor(() => expect(api.changes).toHaveBeenCalledTimes(2));
		await waitFor(() => expect(room.store.canWrite).toBe(true));
		room.release();
		storage.close();
	});
});

describe('room session transition serialization', () => {
	it('holds sign-in until the old logout answer is settled and access is refreshed', async () => {
		const storage = snapshots();
		const locks = serialLocks();
		let finishLogout!: () => void;
		const logoutWait = new Promise<void>((resolve) => (finishLogout = resolve));
		let logoutStarted!: () => void;
		const logoutEntered = new Promise<void>((resolve) => (logoutStarted = resolve));
		const firstApi = fakeApi();
		firstApi.logout.mockImplementation(async () => {
			logoutStarted();
			await logoutWait;
		});
		const first = new RoomHandle(ROOM.slug, {
			api: firstApi,
			snapshotStore: storage,
			sessionLocks: locks,
			createEventSource: (url) => new FakeEventSource(url),
			visibility: null,
			online: null
		});
		first.retain();
		await settle();

		const logout = first.logout();
		await logoutEntered;
		const secondApi = fakeApi();
		const second = new RoomHandle(ROOM.slug, {
			api: secondApi,
			snapshotStore: storage,
			sessionLocks: locks,
			createEventSource: (url) => new FakeEventSource(url),
			visibility: null,
			online: null
		});
		const signingIn = second.login('secret');
		await settle();
		expect(secondApi.login).not.toHaveBeenCalled();
		finishLogout();
		expect(await logout).toEqual({ ok: true, result: {} });
		expect(await signingIn).toEqual({ ok: true, result: ROOM });
		expect(secondApi.login).toHaveBeenCalledTimes(1);
		expect(secondApi.whoAmI).toHaveBeenCalledTimes(1);
		expect(secondApi.changes).toHaveBeenCalledTimes(1);
		await waitFor(() => expect(second.store.canWrite).toBe(true));
		first.release();
		second.release();
		storage.close();
	});

	it('does not enable writes if a newer local sign-out happens during sign-in', async () => {
		const storage = snapshots();
		const locks = serialLocks();
		const api = fakeApi();
		let resolveLogin!: (value: typeof ROOM) => void;
		api.login.mockReturnValue(new Promise((resolve) => (resolveLogin = resolve)));
		const room = new RoomHandle(ROOM.slug, {
			api,
			snapshotStore: storage,
			sessionLocks: locks,
			createEventSource: (url) => new FakeEventSource(url),
			visibility: null,
			online: null
		});
		const signingIn = room.login('secret');
		await settle();
		const logout = room.logout();
		await settle();
		resolveLogin(ROOM);
		expect(await signingIn).toMatchObject({ ok: false, code: 'signed_out' });
		expect(await logout).toEqual({ ok: true, result: {} });
		expect(room.store.canWrite).toBe(false);
		expect(room.store.status).toBe('auth_required');
		expect(room.store.lists).toEqual([]);
		expect(await storage.read({ kind: 'room', slug: ROOM.slug })).toMatchObject({
			ok: false,
			reason: 'signed_out'
		});
		expect(api.whoAmI).not.toHaveBeenCalled();
		expect(api.changes).not.toHaveBeenCalled();
		room.release();
		storage.close();
	});

	it('retries a delayed pre-sign-out operation with its original op_id after revalidation', async () => {
		FakeEventSource.reset();
		const storage = snapshots();
		const api = fakeApi();
		const firstAnswer = deferred<OpResponse>();
		const retryAnswer = deferred<OpResponse>();
		const sends: SentOp[] = [];
		api.sendOp.mockImplementation(async (_slug, op) => {
			sends.push(op);
			return sends.length === 1 ? firstAnswer.promise : retryAnswer.promise;
		});
		const room = new RoomHandle(ROOM.slug, {
			api,
			snapshotStore: storage,
			sessionLocks: serialLocks(),
			createEventSource: (url) => new FakeEventSource(url),
			visibility: null,
			online: null
		});
		room.retain();
		await waitFor(() => expect(room.store.canWrite).toBe(true));
		await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
		const action = room.addListTag(list, 'Shared');
		await waitFor(() => expect(sends).toHaveLength(1));
		const opId = sends[0].op_id;

		expect(await room.logout()).toEqual({ ok: true, result: {} });
		expect(room.queuedOps[0].op_id).toBe(opId);
		expect(FakeEventSource.instances[0].closed).toBe(true);
		expect(await room.login('secret')).toEqual({ ok: true, result: ROOM });
		await waitFor(() => expect(room.store.canWrite).toBe(true));
		await waitFor(() => expect(FakeEventSource.instances).toHaveLength(2));

		firstAnswer.reject(new ApiError(401, 'not_authenticated', 'Sign in to this room.'));
		await settle();
		expect(sends).toHaveLength(1);
		expect(room.signoutHeldOps.map((held) => held.opId)).toEqual([opId]);
		// Access confirmation alone does not release changes held after sign-out.
		expect(room.store.pendingOps.map((pending) => pending.op.op_id)).toEqual([opId]);
		room.sendAfterSignIn();
		await waitFor(() => expect(sends).toHaveLength(2));
		expect(sends[1]).toEqual(sends[0]);
		expect(room.store.queued).toBe(1);
		retryAnswer.resolve(applied(sends[1], 6));
		await action;
		expect(room.store.queued).toBe(0);
		await waitFor(() => expect(room.store.canWrite).toBe(true));
		room.release();
		storage.close();
	});
});

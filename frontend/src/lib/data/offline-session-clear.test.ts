import { describe, expect, it, vi } from 'vitest';
import { LOCAL_SIGNOUT_TIMEOUT_MS } from './index';
import { deferred, ROOM, settle, waitFor } from './test-helpers';
import { ApiError, NetworkError } from './types';
import type { Feed, OpResponse } from './types';
import { type SnapshotStore } from './snapshot-store';
import type { SessionLockManager } from './session-transition';
import { MemoryQueueStorage } from './queue-storage';
import { list, item, feed, snapshots, fakeApi, handle, serialLocks } from './offline-test-helpers';

describe('clear and session boundaries', () => {
	it('keeps the room visible until the sign-out marker is stored, with writes already blocked', async () => {
		const storage = snapshots();
		const api = fakeApi();
		const marker = deferred<{ ok: true; value: undefined }>();
		storage.localSignOut = vi.fn(() => marker.promise) as unknown as SnapshotStore['localSignOut'];
		const room = handle(api, storage);
		await waitFor(() => expect(room.store.canWrite).toBe(true));

		const logout = room.logout();
		await waitFor(() => expect(storage.localSignOut).toHaveBeenCalledTimes(1));
		expect(room.store.status).toBe('ready');
		expect(room.store.canWrite).toBe(false);

		marker.resolve({ ok: true, value: undefined });
		await logout;
		expect(room.store.status).toBe('auth_required');
	});

	it('keeps the room visible when a refresh finishes while the marker is being stored', async () => {
		const storage = snapshots();
		const second = deferred<Feed>();
		let calls = 0;
		const api = fakeApi(() => (++calls === 1 ? Promise.resolve(feed) : second.promise));
		const marker = deferred<{ ok: true; value: undefined }>();
		storage.localSignOut = vi.fn(() => marker.promise) as unknown as SnapshotStore['localSignOut'];
		const room = handle(api, storage);
		await waitFor(() => expect(room.store.canWrite).toBe(true));

		const refreshing = room.store.refresh();
		await waitFor(() => expect(api.changes).toHaveBeenCalledTimes(2));
		const logout = room.logout();
		await waitFor(() => expect(storage.localSignOut).toHaveBeenCalledTimes(1));
		second.resolve(feed);
		await refreshing;
		await settle();
		expect(room.store.status).toBe('ready');

		marker.resolve({ ok: true, value: undefined });
		await logout;
		expect(room.store.status).toBe('auth_required');
		room.release();
		storage.close();
	});

	it('clears the view and reports unconfirmed when the marker never arrives', async () => {
		vi.useFakeTimers();
		try {
			const storage = snapshots();
			const api = fakeApi();
			const marker = deferred<{ ok: true; value: undefined }>();
			storage.localSignOut = vi.fn(
				() => marker.promise
			) as unknown as SnapshotStore['localSignOut'];
			const room = handle(api, storage);
			await waitFor(() => expect(room.store.canWrite).toBe(true));

			const logout = room.logout();
			await vi.advanceTimersByTimeAsync(LOCAL_SIGNOUT_TIMEOUT_MS - 1);
			expect(room.store.status).toBe('ready');
			await vi.advanceTimersByTimeAsync(1);
			expect(await logout).toMatchObject({ ok: false, code: 'local_clear_unconfirmed' });
			expect(room.store.status).toBe('auth_required');
			expect(api.logout).not.toHaveBeenCalled();

			// A late answer, good or bad, changes nothing.
			marker.resolve({ ok: true, value: undefined });
			await vi.advanceTimersByTimeAsync(10);
			expect(room.store.status).toBe('auth_required');
			expect(api.logout).not.toHaveBeenCalled();
			room.release();
			storage.close();
		} finally {
			vi.useRealTimers();
		}
	});

	it('does not start a second server sign-out from its own late clear hint', async () => {
		const storage = snapshots();
		const api = fakeApi();
		const answer = deferred<undefined>();
		api.logout.mockImplementation(() => answer.promise);
		let hint: ((hint: { identity: unknown; generation: number }) => void) | undefined;
		const onClear = storage.onClear.bind(storage);
		storage.onClear = ((listener: never) => {
			hint = listener;
			return onClear(listener);
		}) as unknown as SnapshotStore['onClear'];
		const originalSignOut = storage.localSignOut.bind(storage);
		const hintDelivered = deferred<void>();
		storage.localSignOut = (async (identity: Parameters<SnapshotStore['localSignOut']>[0]) => {
			const result = await originalSignOut(identity);
			// The clear hint reaches this tab only after the call has returned.
			setTimeout(() => {
				hint?.({ identity, generation: 1 });
				hintDelivered.resolve();
			}, 0);
			return result;
		}) as SnapshotStore['localSignOut'];
		// The first lock request (logout's own) waits until the hint has been
		// delivered, so the hint's retry would win the lock if it were allowed to start.
		const inner = serialLocks();
		let armed = false;
		const locks = {
			request: async (name: string, options: LockOptions, callback: () => Promise<unknown>) => {
				if (armed) {
					armed = false;
					await hintDelivered.promise;
				}
				return (inner as never as { request: SessionLockManager['request'] }).request(
					name,
					options,
					callback
				);
			}
		} as unknown as SessionLockManager;
		const room = handle(api, storage, { sessionLocks: locks });
		await waitFor(() => expect(room.store.canWrite).toBe(true));

		armed = true;
		const logout = room.logout();
		await waitFor(() => expect(api.logout).toHaveBeenCalledTimes(1));
		// Let any retry the hint started reach the session lock before the answer.
		await settle();
		answer.resolve(undefined);
		expect(await logout).toEqual({ ok: true, result: {} });
		expect(api.logout).toHaveBeenCalledTimes(1);
		room.release();
		storage.close();
	});

	it.each([new NetworkError(), new ApiError(503, 'unavailable', 'down')])(
		'reports a failed server sign-out as pending, with the contract code',
		async (error) => {
			const storage = snapshots();
			const api = fakeApi();
			api.logout.mockRejectedValue(error);
			const room = handle(api, storage);
			await waitFor(() => expect(room.store.canWrite).toBe(true));
			expect(await room.logout()).toMatchObject({ ok: false, code: 'server_logout_pending' });
			expect(room.store.status).toBe('auth_required');
			room.release();
			storage.close();
		}
	);

	it.each(['rejected', 'failed', 'unanswered'] as const)(
		'keeps a late %s answer out of the cleared view and notices',
		async (outcome) => {
			const storage = snapshots();
			const api = fakeApi();
			const answer = deferred<OpResponse>();
			api.sendOp.mockImplementation(() => answer.promise);
			const room = handle(api, storage);
			await waitFor(() => expect(room.store.canWrite).toBe(true));
			room.store.notify('unknown', 'Old item text');
			const action = room.addItem(list, 'private milk');
			await waitFor(() => expect(api.sendOp).toHaveBeenCalledTimes(1));
			const original = room.queuedOps[0];
			expect(await room.logout()).toEqual({ ok: true, result: {} });
			expect(room.store.notice).toBeNull();
			if (outcome === 'rejected')
				answer.resolve({
					op_id: original.op_id,
					status: 'rejected',
					code: 'duplicate_active',
					message: 'private milk already exists',
					seq: 5
				});
			else if (outcome === 'failed')
				answer.reject(new ApiError(409, 'op_id_reused', 'private milk conflict'));
			else answer.reject(new NetworkError());
			await settle();
			expect(room.store.notice).toBeNull();
			expect(room.store.error).toBeNull();
			expect(room.store.lists).toEqual([]);
			expect(room.store.queued).toBe(0);
			if (outcome === 'unanswered') {
				expect(room.queuedOps[0].op_id).toBe(original.op_id);
				expect(room.store.retrying).toBe(false);
			} else {
				expect(await action).toMatchObject({ ok: false, code: 'session_changed' });
				expect(room.queuedOps).toEqual([]);
			}
			room.release();
			storage.close();
		}
	);

	it('preserves a rejection that arrives after sign-out cleared the room view', async () => {
		const snapshotsStore = snapshots();
		const api = fakeApi();
		const answer = deferred<OpResponse>();
		api.sendOp.mockImplementation(() => answer.promise);
		const queue = new MemoryQueueStorage();
		const room = handle(api, snapshotsStore, { queueStorage: queue });
		await waitFor(() => expect(room.store.canWrite).toBe(true));

		const action = room.setDone(item, true);
		await waitFor(() => expect(api.sendOp).toHaveBeenCalledTimes(1));
		const sent = api.sendOp.mock.calls[0][1];
		expect(await room.logout()).toEqual({ ok: true, result: {} });
		answer.resolve({
			op_id: sent.op_id,
			status: 'rejected',
			code: 'changed_meanwhile',
			message: 'Someone else changed it meanwhile.',
			seq: 6
		});

		await expect(action).resolves.toMatchObject({ ok: false, code: 'session_changed' });
		await waitFor(() => expect(room.store.notSaved).toHaveLength(1));
		await waitFor(async () => expect(await queue.readNotSaved()).toHaveLength(1));
		expect(room.store.notSaved[0]).toMatchObject({ code: 'changed_meanwhile' });
		room.release();
		snapshotsStore.close();
	});

	it('reports that persistent clearing was not confirmed when localSignOut fails', async () => {
		const storage = snapshots();
		const api = fakeApi();
		const room = handle(api, {
			...storage,
			localSignOut: async () => ({ ok: false as const, reason: 'unavailable' as const })
		});
		await waitFor(() => expect(room.store.canWrite).toBe(true));
		const result = await room.logout();
		expect(result).toMatchObject({ ok: false, code: 'local_clear_unconfirmed' });
		if (!result.ok) {
			expect(result.message).toContain('saved data could not be confirmed cleared');
			expect(result.message).toContain('Server sign-out was not attempted');
		}
		expect(api.logout).not.toHaveBeenCalled();
		expect(room.store.lists).toEqual([]);
		room.release();
		storage.close();
	});

	it('reports confirmed DELETE separately from failed marker acknowledgment', async () => {
		const storage = snapshots();
		const api = fakeApi();
		const room = handle(api, {
			...storage,
			acknowledgeServerLogout: async () => ({ ok: false as const, reason: 'unavailable' as const })
		});
		await waitFor(() => expect(room.store.canWrite).toBe(true));
		const result = await room.logout();
		expect(result).toMatchObject({ ok: false, code: 'logout_marker_unacknowledged' });
		if (!result.ok) {
			expect(result.message).toContain('Server sign-out succeeded');
			expect(result.message).toContain('cookie was cleared');
		}
		expect(api.logout).toHaveBeenCalledTimes(1);
		expect(await storage.pendingServerLogouts()).toMatchObject({
			ok: true,
			value: [{ kind: 'room', slug: ROOM.slug }]
		});
		room.release();
		storage.close();
	});

	it('does not claim complete logout without locks, and never deletes a later cookie', async () => {
		const storage = snapshots();
		const api = fakeApi();
		const room = handle(api, storage, { sessionLocks: null });
		await waitFor(() => expect(room.store.canWrite).toBe(true));
		const result = await room.logout();
		expect(result).toMatchObject({ ok: false, code: 'server_logout_pending' });
		expect(api.logout).not.toHaveBeenCalled();
		expect(await storage.pendingServerLogouts()).toMatchObject({
			ok: true,
			value: [{ kind: 'room', slug: ROOM.slug }]
		});
		expect(await room.login('password')).toMatchObject({ ok: false, code: 'logout_pending' });
		expect(api.login).not.toHaveBeenCalled();
		room.release();
		storage.close();
	});

	it('ignores a delayed old clear hint after a newer validated sign-in', async () => {
		const storage = snapshots();
		let hint!: { identity: { kind: 'room'; slug: string }; generation: number };
		let receive!: (value: typeof hint) => void;
		const originalOnClear = storage.onClear.bind(storage);
		const wrapped = {
			...storage,
			onClear: (listener: typeof receive) => {
				receive = listener;
				return originalOnClear((value) => {
					hint = value as typeof hint;
				});
			}
		};
		const room = handle(fakeApi(), wrapped);
		await waitFor(() => expect(room.store.canWrite).toBe(true));
		await storage.clear({ kind: 'room', slug: ROOM.slug });
		expect(hint.generation).toBe(1);
		expect(await room.login('password')).toMatchObject({ ok: true });
		receive(hint);
		await settle();
		await waitFor(() => expect(room.store.canWrite).toBe(true));
		expect(room.store.lists).toEqual([list]);
		room.release();
		storage.close();
	});

	it('does not delete the cookie when a newer sign-in overtakes the marked logout', async () => {
		const storage = snapshots();
		const scan = storage.pendingServerLogouts.bind(storage);
		let overtaken = false;
		const wrapped = {
			...storage,
			pendingServerLogouts: async () => {
				if (!overtaken) {
					overtaken = true;
					await storage.clearSignOutAfterSignIn({ kind: 'room', slug: ROOM.slug });
				}
				return scan();
			}
		};
		const api = fakeApi();
		const room = handle(api, wrapped);
		await waitFor(() => expect(room.store.canWrite).toBe(true));
		expect(await room.logout()).toMatchObject({ ok: false, code: 'server_logout_pending' });
		expect(api.logout).not.toHaveBeenCalled();
		room.release();
		storage.close();
	});

	it('does not report server logout when marker scan is unreadable', async () => {
		const storage = snapshots();
		const pending = storage.pendingServerLogouts.bind(storage);
		const api = fakeApi();
		const room = handle(api, {
			...storage,
			pendingServerLogouts: async () => ({ ok: false as const, reason: 'unavailable' as const })
		});
		await waitFor(() => expect(room.store.canWrite).toBe(true));
		expect(await room.logout()).toMatchObject({ ok: false, code: 'server_logout_pending' });
		expect(api.logout).not.toHaveBeenCalled();
		expect((await pending()).ok).toBe(true);
		room.release();
		storage.close();
	});
});

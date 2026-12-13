import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it, vi } from 'vitest';
import {
	applied,
	deferred,
	makeFeed,
	ROOM,
	settle,
	waitFor,
	WAIT_TIMEOUT_MS
} from './test-helpers';
import { ApiError, NetworkError } from './types';
import type { Item, OpResponse, SentOp } from './types';
import { createQueueStorage, MemoryQueueStorage, type QueueStorage } from './queue-storage';
import { newStoredEntry, type StoredEntry } from './queue-entries';
import { isRecord } from './snapshot-validate';
import {
	list,
	item,
	snapshots,
	fakeApi,
	handle,
	fakeConnectivity,
	nextDatabaseName
} from './offline-test-helpers';

describe('not-saved changes (6.3)', () => {
	function notSavedKey(item: unknown): string | undefined {
		if (!isRecord(item)) return undefined;
		if (typeof item.key === 'string') return item.key;
		return isRecord(item.op) && typeof item.op.op_id === 'string' ? item.op.op_id : undefined;
	}

	/** Records committed IndexedDB bytes after each durable write, using a second connection. */
	function tracingQueueStorage(
		inner: QueueStorage,
		factory: IDBFactory,
		key: string,
		databaseName: string,
		beforeWrite: (method: string) => void
	) {
		const snapshots: { method: string; entries: StoredEntry[]; notSaved: unknown[] }[] = [];
		// Hold the old split-write path if it returns, so the regression cannot
		// pass merely because addNotSaved wins the race with the observer.
		const legacyAddWaiters: Array<() => void> = [];
		const capture = async (method: string) => {
			const reader = createQueueStorage(key, { indexedDB: factory, databaseName });
			snapshots.push({
				method,
				entries: await reader.read(),
				notSaved: await reader.readNotSaved()
			});
		};
		return {
			snapshots,
			releaseLegacyAdds() {
				for (const resume of legacyAddWaiters.splice(0)) resume();
			},
			storage: new Proxy(inner, {
				get(target, prop, receiver) {
					if (prop === 'durable') return target.durable;
					const value = Reflect.get(target, prop, receiver) as unknown;
					if (typeof value !== 'function') return value;
					const method = String(prop);
					if (method === 'read' || method === 'readNotSaved') return value.bind(target);
					return async (...args: unknown[]) => {
						if (method === 'addNotSaved') {
							await new Promise<void>((resolve) => legacyAddWaiters.push(resolve));
						}
						beforeWrite(method);
						const result = await (value as (...innerArgs: unknown[]) => Promise<unknown>).apply(
							target,
							args
						);
						await capture(method);
						return result;
					};
				}
			})
		};
	}

	/** A device that saved the list online, then goes offline with its own queue. */
	async function offlineDevice(queue: QueueStorage = new MemoryQueueStorage()) {
		const storage = snapshots();
		const online = fakeApi();
		const first = handle(online, storage);
		await waitFor(() => expect(first.store.canWrite).toBe(true));
		first.release();
		const connectivity = fakeConnectivity();
		const offlineApi = fakeApi();
		offlineApi.whoAmI.mockRejectedValue(new NetworkError());
		offlineApi.changes.mockRejectedValue(new NetworkError());
		const offline = handle(offlineApi, storage, {
			hydrateSavedView: true,
			queueStorage: queue,
			connectivity: connectivity.target
		});
		await waitFor(() => expect(offlineApi.whoAmI).toHaveBeenCalledTimes(1));
		await settle();
		return { storage, offline, offlineApi, connectivity };
	}

	/** Back online: the server answers `answer` for each op, and the feed says `items`. */
	function reconnect(
		device: Awaited<ReturnType<typeof offlineDevice>>,
		answer: (op: SentOp) => OpResponse,
		items: Item[] = [{ ...item, done: false, changed_seq: 6 }]
	) {
		const { offlineApi, connectivity } = device;
		offlineApi.sendOp.mockImplementation(async (_slug, op) => answer(op));
		offlineApi.whoAmI.mockResolvedValue(ROOM);
		offlineApi.changes.mockResolvedValue(makeFeed({ seq: 8, full: true, lists: [list], items }));
		connectivity.emit('online');
	}

	it('puts a change refused after it waited on the Not saved list, not in a toast', async () => {
		const device = await offlineDevice();
		const { offline } = device;
		void offline.setDone(item, true);
		reconnect(device, (op) => ({
			op_id: op.op_id,
			status: 'rejected',
			code: 'changed_meanwhile',
			message: 'Someone else changed this meanwhile.',
			seq: 8
		}));

		await waitFor(() => expect(offline.store.notSaved).toHaveLength(1));
		expect(offline.store.notSaved[0]).toMatchObject({
			code: 'changed_meanwhile',
			text: "Tick 'milk': someone else changed it meanwhile."
		});
		expect(offline.store.notice).toBeNull();
		expect(offline.store.item(item.uid)?.done).toBe(false);
		offline.release();
		device.storage.close();
	});

	it.each([
		{
			name: 'changed_meanwhile reject',
			answer: (op: SentOp): OpResponse => ({
				op_id: op.op_id,
				status: 'rejected',
				code: 'changed_meanwhile',
				message: 'Someone else changed this meanwhile.',
				seq: 8
			})
		},
		{
			name: 'HTTP failure',
			answer: (): never => {
				throw new ApiError(422, 'invalid_request', 'This request is not valid.');
			}
		}
	])(
		'keeps a waited $name in the same durable record that drops the queue entry',
		async ({ answer }) => {
			const factory = new IDBFactory();
			const key = `room:${ROOM.slug}`;
			const databaseName = nextDatabaseName('offline-settle');
			const inner = createQueueStorage(key, { indexedDB: factory, databaseName });
			const visibleBeforeCommit: number[] = [];
			const traced = tracingQueueStorage(inner, factory, key, databaseName, (method) => {
				if (method === 'settleRejected')
					visibleBeforeCommit.push(device.offline.store.notSaved.length);
			});
			let rejectedId = '';
			const device = await offlineDevice(traced.storage);
			try {
				void device.offline.setDone(item, true);
				const { offlineApi, connectivity } = device;
				offlineApi.sendOp.mockImplementation(async (_slug, op) => {
					rejectedId = op.op_id;
					return answer(op);
				});
				offlineApi.whoAmI.mockResolvedValue(ROOM);
				offlineApi.changes.mockResolvedValue(
					makeFeed({
						seq: 8,
						full: true,
						lists: [list],
						items: [{ ...item, done: false, changed_seq: 6 }]
					})
				);
				connectivity.emit('online');

				await waitFor(() => {
					expect(rejectedId).not.toBe('');
					const afterDrop = traced.snapshots.filter(
						(snap) => !snap.entries.some((entry) => entry.opId === rejectedId)
					);
					expect(afterDrop.length).toBeGreaterThan(0);
				});
				const afterDrop = traced.snapshots.filter(
					(snap) => !snap.entries.some((entry) => entry.opId === rejectedId)
				);
				// No committed snapshot may lose the queued op before it holds the rejection.
				for (const snap of afterDrop) {
					expect(snap.notSaved.map(notSavedKey), `${snap.method} dropped ${rejectedId}`).toContain(
						rejectedId
					);
				}
				traced.releaseLegacyAdds();
				await waitFor(() => expect(device.offline.store.notSaved).toHaveLength(1));
				expect(device.offline.store.notSaved[0].key).toBe(rejectedId);
				const reopened = createQueueStorage(key, { indexedDB: factory, databaseName });
				expect(await reopened.read()).toEqual([]);
				expect((await reopened.readNotSaved()).map(notSavedKey)).toEqual([rejectedId]);
				expect(visibleBeforeCommit).toEqual([0]);
			} finally {
				traced.releaseLegacyAdds();
				device.offline.release();
				device.storage.close();
			}
		}
	);

	it('restores persisted rejections after a reload and does not retry them automatically', async () => {
		const queue = createQueueStorage(`room:${ROOM.slug}`, {
			indexedDB: new IDBFactory(),
			databaseName: nextDatabaseName('offline-rejection')
		});
		const device = await offlineDevice(queue);
		void device.offline.setDone(item, true);
		reconnect(device, (op) => ({
			op_id: op.op_id,
			status: 'rejected',
			code: 'changed_meanwhile',
			message: 'Someone else changed this meanwhile.',
			seq: 8
		}));
		await waitFor(() => expect(device.offline.store.notSaved).toHaveLength(1));
		await waitFor(async () => expect(await queue.readNotSaved()).toHaveLength(1));
		device.offline.release();

		const api = fakeApi();
		const reopened = handle(api, device.storage, {
			hydrateSavedView: true,
			queueStorage: queue
		});
		await waitFor(() => expect(reopened.store.notSaved).toHaveLength(1));
		await waitFor(() => expect(reopened.store.canWrite).toBe(true));
		expect(reopened.store.notSaved[0]).toMatchObject({
			code: 'changed_meanwhile',
			text: "Tick 'milk': someone else changed it meanwhile."
		});
		expect(api.sendOp).not.toHaveBeenCalled();

		reopened.store.dismissNotSaved(reopened.store.notSaved[0].id);
		await waitFor(async () => expect(await queue.readNotSaved()).toEqual([]));
		reopened.release();
		device.storage.close();
	});

	it("sends a refused change again as a new op, based on the row's current changed_seq", async () => {
		const device = await offlineDevice();
		const { offline } = device;
		void offline.setDone(item, true);
		const first: SentOp[] = [];
		reconnect(device, (op) => {
			first.push(op);
			return {
				op_id: op.op_id,
				status: 'rejected',
				code: 'changed_meanwhile',
				message: '',
				seq: 8
			};
		});
		await waitFor(() => expect(offline.store.notSaved).toHaveLength(1));
		await waitFor(() => expect(offline.store.canWrite).toBe(true));

		// Someone changed the row again: the device now knows changed_seq 9.
		const again: SentOp[] = [];
		const retryAnswer = deferred<OpResponse>();
		device.offlineApi.sendOp.mockImplementation(async (_slug, op) => {
			again.push(op);
			return retryAnswer.promise;
		});
		device.offlineApi.changes.mockResolvedValue(
			makeFeed({
				seq: 9,
				full: true,
				lists: [list],
				items: [{ ...item, done: false, changed_seq: 9 }]
			})
		);
		await offline.store.refresh();

		const retrying = offline.saveMineAnyway(offline.store.notSaved[0].id);
		await waitFor(() => expect(again).toHaveLength(1));
		expect(offline.store.notSaved).toHaveLength(1);
		retryAnswer.resolve({
			op_id: again[0].op_id,
			status: 'applied',
			result: { changed_seq: 10 },
			seq: 9
		});
		const result = await retrying;
		expect(result.ok).toBe(true);
		expect(offline.store.notSaved).toEqual([]);
		expect(again).toHaveLength(1);
		expect(again[0]).toMatchObject({
			type: 'item.set_done',
			item_uid: item.uid,
			done: true,
			base_seq: 9
		});
		expect(again[0].op_id).not.toBe(first[0].op_id);
		offline.release();
		device.storage.close();
	});

	it.each(['applied', 'rejected'] as const)(
		'finishes an in-flight Save mine anyway after sign-out (%s)',
		async (status) => {
			const queue = createQueueStorage('room:home', { indexedDB: new IDBFactory() });
			const device = await offlineDevice(queue);
			const { offline, offlineApi } = device;
			void offline.setDone(item, true);
			reconnect(device, (op) => ({
				op_id: op.op_id,
				status: 'rejected',
				code: 'changed_meanwhile',
				message: 'Changed.',
				seq: 8
			}));
			await waitFor(() => expect(offline.store.notSaved).toHaveLength(1));
			await waitFor(() => expect(offline.store.canWrite).toBe(true));
			const retryAnswer = deferred<OpResponse>();
			offlineApi.sendOp.mockImplementation(async () => retryAnswer.promise);
			const retry = offline.saveMineAnyway(offline.store.notSaved[0].id);
			await waitFor(() => expect(offlineApi.sendOp).toHaveBeenCalledTimes(2));
			const sent = offlineApi.sendOp.mock.calls[1][1];
			await waitFor(async () =>
				expect(await queue.readNotSaved()).toMatchObject([{ retryOpId: sent.op_id }])
			);
			const logout = offline.logout();
			await waitFor(() => expect(offline.store.status).toBe('auth_required'));
			retryAnswer.resolve(
				status === 'applied'
					? applied(sent, 9)
					: {
							op_id: sent.op_id,
							status,
							code: 'changed_meanwhile',
							message: 'Still changed.',
							seq: 9
						}
			);
			await retry;
			await logout;
			await waitFor(async () =>
				expect(await queue.readNotSaved()).toHaveLength(status === 'applied' ? 0 : 1)
			);
			if (status === 'rejected') {
				expect(offline.store.notSaved).toMatchObject([
					{ code: 'changed_meanwhile', message: 'Still changed.' }
				]);
				expect(offline.store.notSaved[0].retryOpId).toBeUndefined();
				expect(await queue.readNotSaved()).toMatchObject([{ message: 'Still changed.' }]);
			} else expect(offline.store.notSaved).toEqual([]);
			expect(await queue.read()).toEqual([]);
			expect(offline.store.status).toBe('auth_required');
			expect(offline.store.room).toBeNull();
			offline.release();
			device.storage.close();
		}
	);

	it('shows a loaded op that may already have been sent once, as uncertain', async () => {
		const storage = snapshots();
		const online = fakeApi();
		const first = handle(online, storage);
		// Keep this test's original 50 ms polling: canWrite and waitingCount do not
		// prove that the saved view has finished writing or loading (lr-347.10.1).
		await vi.waitFor(() => expect(first.store.canWrite).toBe(true), {
			timeout: WAIT_TIMEOUT_MS,
			interval: 50
		});
		first.release();
		const queue = new MemoryQueueStorage();
		const sent: SentOp = {
			op_id: 'maybe-sent',
			type: 'item.quantity_delta',
			list_uid: list.uid,
			item_uid: item.uid,
			delta: 1
		};
		await queue.add({ ...newStoredEntry(sent, '2026-10-06T17:00:00.000Z'), sent: true });
		const connectivity = fakeConnectivity();
		const offlineApi = fakeApi();
		offlineApi.whoAmI.mockRejectedValue(new NetworkError());
		offlineApi.changes.mockRejectedValue(new NetworkError());
		const offline = handle(offlineApi, storage, {
			hydrateSavedView: true,
			queueStorage: queue,
			connectivity: connectivity.target
		});
		await vi.waitFor(() => expect(offline.waitingCount).toBe(1), {
			timeout: WAIT_TIMEOUT_MS,
			interval: 50
		});
		await settle();
		// The server may already have the +1: the saved quantity is shown, not one more.
		expect(offline.store.item(item.uid)?.quantity).toBe(item.quantity);
		expect(offline.store.pendingOps[0]).toMatchObject({ uncertain: true });
		offline.release();
		storage.close();
	});
});

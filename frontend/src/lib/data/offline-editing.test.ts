import { describe, expect, it } from 'vitest';
import {
	applied,
	deferred,
	makeFeed,
	makeItem,
	ROOM,
	settle,
	type Deferred,
	waitFor
} from './test-helpers';
import { NetworkError } from './types';
import type { Feed, OpResponse, SentOp } from './types';
import { MemoryQueueStorage } from './queue-storage';
import { newStoredEntry } from './queue-entries';
import { usualItemSuggestions } from '#lib/list/items.ts';
import { list, item, snapshots, fakeApi, handle, fakeConnectivity } from './offline-test-helpers';

describe('offline editing (6.2d)', () => {
	/** A server that answers what the device sends, with the rows it changed. */
	function answering(api: ReturnType<typeof fakeApi>, sent: SentOp[], onSent?: () => void) {
		api.sendOp.mockImplementation(async (_slug, op) => {
			sent.push(op);
			onSent?.();
			const result =
				op.type === 'item.add'
					? { item_uid: op.uid, outcome: 'added' as const, changed_seq: 3 }
					: { changed_seq: 2 };
			return { op_id: op.op_id, status: 'applied', result, seq: 7 };
		});
	}

	it('keeps offline edits across a reload, shows them, and sends them in order when back online', async () => {
		const storage = snapshots();
		const queue = new MemoryQueueStorage();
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
		expect(offline.store.canEdit).toBe(true);
		expect(offline.store.canWrite).toBe(false);

		void offline.setDone(item, true);
		void offline.editItem(item, { name: 'Milk', description: 'cold' });
		void offline.addItem(list, '\u0085Oat Milk\u0085');
		expect(offlineApi.sendOp).not.toHaveBeenCalled();
		expect(offline.store.item(item.uid)).toMatchObject({ name: 'Milk' });
		expect(offline.store.itemsOf(list.uid).map((row) => row.name)).toContain('Oat Milk');
		// The three ops are written to storage before the page is closed.
		await waitFor(async () => expect(await queue.read()).toHaveLength(3));
		offline.release();

		// A reload while still offline: the stored ops are projected at once.
		const reloaded = handle(offlineApi, storage, { hydrateSavedView: true, queueStorage: queue });
		await waitFor(() => expect(reloaded.store.itemsOf(list.uid)).toHaveLength(2));
		expect(reloaded.queuedOps.map((sent) => sent.type)).toEqual([
			'item.set_done',
			'item.edit',
			'item.add'
		]);
		expect(reloaded.store.itemsOf(list.uid).map((row) => row.name)).toContain('Oat Milk');
		expect(reloaded.queuedOps[2]).toMatchObject({
			type: 'item.add',
			name: '\u0085Oat Milk\u0085'
		});
		expect(reloaded.store.item(item.uid)).toMatchObject({ done: true, description: 'cold' });
		expect(reloaded.waitingCount).toBe(3);

		// Back online: the 'online' signal revalidates, and the queue goes out in order.
		const sent: SentOp[] = [];
		const flushed = deferred<void>();
		answering(offlineApi, sent, () => {
			if (sent.length === 3) flushed.resolve();
		});
		offlineApi.whoAmI.mockResolvedValue(ROOM);
		offlineApi.changes.mockResolvedValue(
			makeFeed({
				seq: 7,
				full: true,
				lists: [list],
				items: [{ ...item, done: true, changed_seq: 2 }]
			})
		);
		connectivity.emit('online');
		// Wait for the third send itself, not for a polled count.
		await flushed.promise;
		expect(offlineApi.sendOp).toHaveBeenCalledTimes(3);
		expect(sent.map((op) => op.type)).toEqual(['item.set_done', 'item.edit', 'item.add']);
		expect(sent[0]).toMatchObject({ item_uid: item.uid, done: true, base_seq: 1 });
		// The edit was based on the same view: its base moved to the seq the tick got.
		expect(sent[1]).toMatchObject({ base_seq: 2, name: 'Milk', description: 'cold' });
		expect(sent[2]).toMatchObject({ name: '\u0085Oat Milk\u0085' });
		await waitFor(() => expect(reloaded.waitingCount).toBe(0));
		expect(reloaded.queuedOps).toEqual([]);
		reloaded.release();
		storage.close();
	});

	it('queues and replays a usual checked item through the normal add operation', async () => {
		const storage = snapshots();
		const queue = new MemoryQueueStorage();
		const usualItem = makeItem(list.uid, {
			uid: 'usual-oat-milk',
			name: 'Oat Milk',
			done: true,
			completed_at: '2026-10-06T17:00:00.000Z',
			add_count: 2
		});
		const initialFeed = makeFeed({ seq: 5, full: true, lists: [list], items: [usualItem] });
		const online = handle(
			fakeApi(async () => initialFeed),
			storage
		);
		await waitFor(() => expect(online.store.canWrite).toBe(true));
		await waitFor(async () => {
			const saved = await storage.read({ kind: 'room', slug: ROOM.slug });
			expect(saved.ok && saved.value?.items).toEqual([usualItem]);
		});
		online.release();

		const connectivity = fakeConnectivity();
		const api = fakeApi(async () => {
			throw new NetworkError();
		});
		api.whoAmI.mockRejectedValue(new NetworkError());
		const offline = handle(api, storage, {
			hydrateSavedView: true,
			queueStorage: queue,
			connectivity: connectivity.target
		});
		await waitFor(() => expect(offline.store.canEdit).toBe(true));

		const [name] = usualItemSuggestions(offline.store.itemsOf(list.uid), '');
		expect(name).toBe('Oat Milk');
		const added = await offline.addItem(list, name);
		expect(added).toMatchObject({ ok: true, pending: true });
		expect(offline.store.item(usualItem.uid)).toMatchObject({
			done: false,
			add_count: 3
		});
		await waitFor(async () => expect(await queue.read()).toHaveLength(1));
		const [queued] = await queue.read();
		expect(queued.op).toMatchObject({ type: 'item.add', list_uid: list.uid, name });

		const sent: SentOp[] = [];
		api.sendOp.mockImplementation(async (_slug, op) => {
			sent.push(op);
			return applied(op, 6, {
				item_uid: usualItem.uid,
				outcome: 'restored',
				changed_seq: 6
			});
		});
		api.whoAmI.mockResolvedValue(ROOM);
		api.changes.mockResolvedValue(
			makeFeed({
				seq: 6,
				full: true,
				lists: [list],
				items: [
					{
						...usualItem,
						done: false,
						completed_at: null,
						add_count: 3,
						changed_seq: 6
					}
				]
			})
		);
		connectivity.emit('online');
		await waitFor(() => expect(sent).toHaveLength(1));
		await waitFor(() => expect(offline.waitingCount).toBe(0));
		expect(sent[0]).toMatchObject({
			type: 'item.add',
			list_uid: list.uid,
			name: 'Oat Milk'
		});
		expect(offline.store.item(usualItem.uid)).toMatchObject({ done: false, add_count: 3 });
		expect(await queue.read()).toEqual([]);
		offline.release();
		storage.close();
	});

	async function queueOfflineUnicodeAdd() {
		const storage = snapshots();
		const queue = new MemoryQueueStorage();
		const existing = makeItem(list.uid, { uid: 'old-cyrillic', name: '\u1c89' });
		const initialFeed = makeFeed({ seq: 5, full: true, lists: [list], items: [existing] });
		const online = handle(
			fakeApi(async () => initialFeed),
			storage
		);
		await waitFor(() => expect(online.store.canWrite).toBe(true));
		await waitFor(async () =>
			expect((await storage.read({ kind: 'room', slug: ROOM.slug })).ok).toBe(true)
		);
		online.release();

		const connectivity = fakeConnectivity();
		const api = fakeApi();
		api.whoAmI.mockRejectedValue(new NetworkError());
		api.changes.mockRejectedValue(new NetworkError());
		const offline = handle(api, storage, {
			hydrateSavedView: true,
			connectivity: connectivity.target,
			queueStorage: queue
		});
		await waitFor(() => expect(api.whoAmI).toHaveBeenCalledTimes(1));
		await waitFor(() => expect(offline.store.canEdit).toBe(true));

		const name = '\u1c8a';
		const result = await offline.addItem(list, name);
		expect(result).toMatchObject({ ok: true, pending: true });
		await waitFor(async () => expect(await queue.read()).toHaveLength(1));
		const [stored] = await queue.read();
		const clientSeesDuplicate = '\u1c89'.toLowerCase() === name.toLowerCase();
		expect(offline.store.itemsOf(list.uid).map((row) => row.name)).toEqual(
			clientSeesDuplicate ? ['\u1c89'] : ['\u1c89', name]
		);
		return { storage, queue, existing, initialFeed, connectivity, api, offline, name, stored };
	}

	it('queues a locally duplicate-looking Unicode add until the server accepts it', async () => {
		const { storage, queue, existing, connectivity, api, offline, name, stored } =
			await queueOfflineUnicodeAdd();
		expect(stored.op).toMatchObject({ type: 'item.add', name });

		const added = makeItem(list.uid, { uid: 'new-cyrillic', name, changed_seq: 6 });
		const sent: SentOp[] = [];
		api.sendOp.mockImplementation(async (_slug, op) => {
			sent.push(op);
			return applied(op, 6, {
				item_uid: added.uid,
				outcome: 'added',
				changed_seq: 6
			});
		});
		api.whoAmI.mockResolvedValue(ROOM);
		api.changes.mockResolvedValue(
			makeFeed({ seq: 6, full: true, lists: [list], items: [existing, added] })
		);
		connectivity.emit('online');
		await waitFor(() => expect(sent).toHaveLength(1));
		await waitFor(() => expect(offline.waitingCount).toBe(0));
		expect(sent[0]).toMatchObject({ name });
		await waitFor(() =>
			expect(
				offline.store
					.itemsOf(list.uid)
					.map((row) => row.name)
					.sort()
			).toEqual(['\u1c89', name].sort())
		);
		expect(await queue.read()).toEqual([]);
		offline.release();
		storage.close();
	});

	it('removes an optimistic Unicode add when the server rejects it', async () => {
		const { storage, queue, existing, initialFeed, connectivity, api, offline, name, stored } =
			await queueOfflineUnicodeAdd();

		const sent: SentOp[] = [];
		api.sendOp.mockImplementation(async (_slug, op) => {
			sent.push(op);
			return {
				op_id: op.op_id,
				status: 'rejected',
				code: 'duplicate_active',
				message: 'The server considers this an existing item.',
				seq: 5,
				item_uid: existing.uid
			};
		});
		api.whoAmI.mockResolvedValue(ROOM);
		api.changes.mockResolvedValue(initialFeed);
		connectivity.emit('online');
		await waitFor(() => expect(sent).toHaveLength(1));
		await waitFor(() => expect(offline.waitingCount).toBe(0));
		expect(sent[0]).toMatchObject({ name });
		expect(stored.op).toMatchObject({ type: 'item.add', name });
		expect(offline.store.itemsOf(list.uid).map((row) => row.name)).toEqual(['\u1c89']);
		expect(offline.store.pendingOps).toHaveLength(0);
		expect(offline.store.notSaved).toHaveLength(0);
		expect(await queue.read()).toEqual([]);
		expect(await queue.readNotSaved()).toHaveLength(0);
		offline.release();
		storage.close();
	});

	it('replays an older lowercase add body without rewriting its queued op', async () => {
		const storage = snapshots();
		const queue = new MemoryQueueStorage();
		const oldQueuedOp: SentOp = {
			op_id: 'old-lowercase-add',
			type: 'item.add',
			list_uid: list.uid,
			name: 'oat milk'
		};
		await queue.add(newStoredEntry(oldQueuedOp, new Date(Date.now() - 60_000).toISOString()));
		const sent: SentOp[] = [];
		const api = fakeApi();
		api.sendOp.mockImplementation(async (_slug, op) => {
			sent.push(op);
			return {
				op_id: op.op_id,
				status: 'applied',
				result: { item_uid: 'legacy-server-item', outcome: 'added', changed_seq: 6 },
				seq: 6
			};
		});
		api.changes.mockResolvedValue(
			makeFeed({
				seq: 6,
				full: true,
				lists: [list],
				items: [
					item,
					makeItem(list.uid, { uid: 'legacy-server-item', name: 'oat milk', changed_seq: 6 })
				]
			})
		);
		const room = handle(api, storage, { hydrateSavedView: true, queueStorage: queue });

		await waitFor(() => expect(api.sendOp).toHaveBeenCalledTimes(1));
		await waitFor(() => expect(room.waitingCount).toBe(0));
		expect(sent).toEqual([oldQueuedOp]);
		expect(room.store.item('legacy-server-item')?.name).toBe('oat milk');
		room.release();
		storage.close();
	});

	it('moves later ops on a new item to the existing item when the add is a duplicate', async () => {
		const storage = snapshots();
		const queue = new MemoryQueueStorage();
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

		const added = await offline.addItem(list, 'eggs');
		expect(added).toMatchObject({ ok: true, result: { outcome: 'added' } });
		const addOp = offline.queuedOps[0];
		if (addOp.type !== 'item.add' || addOp.uid === undefined) throw new Error('no add queued');
		const eggsUid = addOp.uid;
		void offline.setDone({ uid: eggsUid, list_uid: list.uid, changed_seq: 0 }, true);
		expect(offline.store.itemsOf(list.uid).map((row) => row.name)).toContain('eggs');
		offline.release();

		// The server already had "eggs" on the list: its add is a duplicate.
		const sent: SentOp[] = [];
		offlineApi.sendOp.mockImplementation(async (_slug, op) => {
			sent.push(op);
			if (op.type === 'item.add') {
				return {
					op_id: op.op_id,
					status: 'rejected',
					code: 'duplicate_active',
					message: "'eggs' is already on the list",
					item_uid: 'kept-eggs',
					seq: 8
				};
			}
			return { op_id: op.op_id, status: 'applied', result: {}, seq: 8 };
		});
		offlineApi.whoAmI.mockResolvedValue(ROOM);
		offlineApi.changes.mockResolvedValue(
			makeFeed({ seq: 8, full: true, lists: [list], items: [item] })
		);
		const back = handle(offlineApi, storage, {
			hydrateSavedView: true,
			queueStorage: queue,
			connectivity: connectivity.target
		});
		await waitFor(() => expect(offlineApi.sendOp).toHaveBeenCalledTimes(2));
		expect(sent[1]).toMatchObject({ type: 'item.set_done', item_uid: 'kept-eggs', done: true });
		// The waited add is not an error (R6): no toast and no Not saved entry.
		await settle();
		expect(back.store.notice).toBeNull();
		expect(back.store.notSaved).toEqual([]);
		back.release();
		storage.close();
	});

	it('bases a change on the seq its own answer just gave the row, before the feed shows it', async () => {
		const storage = snapshots();
		const api = fakeApi();
		const sent: SentOp[] = [];
		const answers: Deferred<OpResponse>[] = [];
		api.sendOp.mockImplementation(async (_slug, op) => {
			sent.push(op);
			const answer = deferred<OpResponse>();
			answers.push(answer);
			return answer.promise;
		});
		const room = handle(api, storage);
		await waitFor(() => expect(room.store.canWrite).toBe(true));
		// From now on the feed does not answer: the device only has its own answers.
		api.changes.mockImplementation(() => new Promise<Feed>(() => undefined));

		void room.toggleItemTag(item, 'Market');
		await waitFor(() => expect(sent).toHaveLength(1));
		answers[0].resolve({
			op_id: sent[0].op_id,
			status: 'applied',
			result: { changed_seq: 2 },
			seq: 6
		});
		await waitFor(() => expect(room.store.item(item.uid)?.changed_seq).toBe(2));

		const row = room.store.item(item.uid);
		if (!row) throw new Error('the item is not shown');
		void room.setDone(row, true);
		await waitFor(() => expect(sent).toHaveLength(2));
		expect(sent[1]).toMatchObject({ type: 'item.set_done', base_seq: 2 });
		room.release();
		storage.close();
	});
});

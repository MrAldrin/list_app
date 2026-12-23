/** Room feed obligations over HTTP, using only disposable SQLite databases. */
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from './support/fixtures';
import {
	addItem,
	apply,
	copyDb,
	createList,
	feed,
	inOrder,
	member,
	storage
} from './support/room-api';
import { TestServer } from './support/server';

test(
	'pruned prefix recovers without moving the cursor',
	{ tag: '@own-server' },
	async ({ server }) => {
		// An old cursor gets a full snapshot; at the floor, a delta is enough.
		const room = `/api/v1/rooms/${server.roomSlug}`;
		const client = await member(server);
		const listUid = (await createList(client, room)).result.list_uid;
		const [milk, bread, eggs] = await inOrder(
			['milk', 'bread', 'eggs'],
			async (name) => await addItem(client, room, listUid, name)
		);
		const before = (await feed(client, room, 0)).seq;
		const deleteSeqs = await inOrder(
			[milk, bread, eggs],
			async (uid) =>
				(await apply(client, room, 'item.delete', { list_uid: listUid, item_uid: uid })).seq
		);
		const [, floor, current] = deleteSeqs;
		expect(
			(await feed(client, room, before)).deletions.map((row: { uid: string }) => row.uid)
		).toEqual([milk, bread, eggs]);
		await server.stop();
		{
			using db = storage(server);
			db.execute(
				"UPDATE deletions SET created_at = strftime('%Y-%m-%dT%H:%M:%fZ','now','-91 days') WHERE uid=?",
				[bread]
			);
			db.execute(
				"UPDATE deletions SET created_at = strftime('%Y-%m-%dT%H:%M:%fZ','now','-89 days') WHERE uid=?",
				[eggs]
			);
		}
		await server.start();
		expect(server.query('SELECT uid FROM deletions')).toEqual([[eggs]]);
		expect(server.query('SELECT list_uid, changed_seq FROM share_seq_floors')).toEqual([
			[listUid, floor]
		]);
		expect(server.query('SELECT deletions_pruned_seq FROM rooms')).toEqual([[floor]]);
		const recovered = await feed(client, room, before);
		expect(recovered).toEqual(await feed(client, room, 0));
		expect(recovered.seq).toEqual(current);
		expect(recovered.full).toBe(true);
		expect(recovered.deletions).toEqual([]);
		expect(recovered.lists.map((row: { uid: string }) => row.uid)).toEqual([listUid]);
		const delta = await feed(client, room, floor);
		expect(delta.seq).toEqual(current);
		expect(delta.full).toBe(false);
		expect(delta.deletions).toEqual([{ kind: 'item', uid: eggs }]);
	}
);

test('sync reads on the same existing data', { tag: '@own-server' }, async ({ tmpPath }) => {
	// Compare a few room reads, not the servers or their whole API.
	for (const directory of [path.join(tmpPath, 'original'), path.join(tmpPath, 'bun')])
		mkdirSync(directory);
	const reference = await TestServer.create(path.join(tmpPath, 'original'));
	const bun = await TestServer.create(path.join(tmpPath, 'bun'));
	try {
		await reference.start();
		const room = `/api/v1/rooms/${reference.roomSlug}`;
		const py = await member(reference);
		const listUid = (await createList(py, room)).result.list_uid;
		const legacy = await addItem(py, room, listUid, 'legacy');
		const kept = await addItem(py, room, listUid, 'kept');
		const gone = await addItem(py, room, listUid, 'gone');
		const before = (await feed(py, room, 0)).seq;
		await apply(py, room, 'item.delete', { list_uid: listUid, item_uid: gone });
		const renamed = (await apply(py, room, 'room.rename', { name: 'Pantry' })).seq;
		// Model rows carried through a migration, including lenient stored fields.
		{
			using db = storage(reference);
			db.execute('UPDATE lists SET changed_seq=0,list_tags=?,tag_colors=? WHERE uid=?', [
				'["Zoo",2,"apple","Apple"]',
				'{"Zoo":2}',
				listUid
			]);
			const [[guard]] = db.execute(
				"SELECT sql FROM sqlite_master WHERE name='items_field_rules_update'"
			);
			db.execute('DROP TRIGGER items_field_rules_update');
			db.execute(
				"UPDATE items SET changed_seq=0, quantity=NULL, description=NULL, done=1, completed_at='not a date', active_tags='bad json', added_at=NULL WHERE uid=?",
				[legacy]
			);
			db.execute(guard);
			db.execute(
				`UPDATE items SET done=1, completed_at='2024-11-06 08:30:11.123456+01:00', active_tags='["Zoo",1,"apple"]' WHERE uid=?`,
				[kept]
			);
		}
		await copyDb(reference, bun);
		await bun.start();
		const client = await member(bun);
		const full = await feed(client, room, 0);
		expect(full.lists[0].changed_seq).toBe(0);
		expect(full.lists[0].tags).toEqual(['apple', 'Apple', 'Zoo']);
		const [old, done] = full.items;
		expect(old.uid).toEqual(legacy);
		expect(old.changed_seq).toBe(0);
		expect([old.quantity, old.description, old.tags, old.completed_at]).toEqual([1, '', [], null]);
		expect(done.uid).toEqual(kept);
		expect(done.completed_at).toBe('2024-11-06T07:30:11.123456Z');
		expect((await feed(client, room, before)).deletions).toEqual([{ kind: 'item', uid: gone }]);
		expect((await feed(client, room, renamed)).full).toBe(false);
		for (const since of [0, before, renamed, full.seq, full.seq + 1]) {
			expect(await feed(client, room, since)).toEqual(await feed(py, room, since));
		}
		const newer = (await apply(py, room, 'room.rename', { name: 'After backup' })).seq;
		expect(newer).toBeGreaterThan(full.seq);
		// The client's cursor came from a later write than the Bun copy has.
		expect(await feed(client, room, newer)).toEqual(full);
	} finally {
		await bun.stop();
		await reference.stop();
	}
});

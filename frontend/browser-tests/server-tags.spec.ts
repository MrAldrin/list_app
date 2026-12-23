/** Tag and visibility obligations against Bun HTTP routes and disposable SQLite. */
import { expect, test } from './support/fixtures';
import {
	addItem,
	answer,
	apply,
	createList,
	feed,
	member,
	op,
	reused,
	storage
} from './support/room-api';

test('tag toggle replay and retention', { tag: '@own-server' }, async ({ server }) => {
	// SetItemTag, ChangeOrUndo, ApplyOnce, AnswerRetention.
	const room = `/api/v1/rooms/${server.roomSlug}`;
	const path = `${room}/ops`;
	const client = await member(server);
	const uid = (await createList(client, room)).result.list_uid;
	const item = await addItem(client, room, uid, 'milk');
	const target = { list_uid: uid, item_uid: item, tag: 'Market' };
	const turnOn = op('item.toggle_tag', { ...target, active: true });
	const applied = await answer(client, path, turnOn);
	expect(applied.result.changed_seq).toEqual(applied.seq);
	expect((await apply(client, room, 'item.toggle_tag', { ...target, active: true })).seq).toEqual(
		applied.seq
	);
	const toggle = op('item.toggle_tag', target);
	const off = await answer(client, path, toggle);
	expect((await feed(client, room, applied.seq)).items[0].tags).toEqual([]);
	expect(await answer(client, path, toggle)).toEqual(off);
	// Replay does not turn it on again.
	expect(await answer(client, path, turnOn)).toEqual(applied);
	await reused(client, path, { ...toggle, ...{ active: true } });
	await reused(client, path, { ...toggle, ...{ active: null } });
	expect((await feed(client, room, off.seq)).items).toEqual([]);

	await server.stop();
	{
		using db = storage(server);
		db.execute("UPDATE processed_ops SET created_at = '2000-01-01' WHERE op_id = ?", [
			toggle.op_id
		]);
	}
	await server.start();
	const restarted = await member(server);
	expect(server.query('SELECT 1 FROM processed_ops WHERE op_id = ?', [toggle.op_id])).toEqual([]);
	expect(await answer(restarted, path, turnOn)).toEqual(applied);
	expect((await answer(restarted, path, toggle)).seq).toBeGreaterThan(off.seq);
	expect((await feed(restarted, room, off.seq)).items[0].tags).toEqual(['Market']);
});

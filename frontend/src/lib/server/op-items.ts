import { SqliteClient } from '@effect/sql-sqlite-bun';
import { Effect } from 'effect';
import { itemNameKey } from './op-name-keys';
import { Refusal, textField, uuid, version, type Operation } from './op-domain';
import { cycle, mergeDue, resolveDue, undated } from './op-due';
import { freshUid, unavailableList, type ListRow } from './op-lists';

type ItemRow = {
	id: number;
	uid: string;
	name: string;
	description: string | null;
	quantity: number | null;
	done: number;
	changed_seq: number;
	date: string | null;
	due_time: string | null;
	due_timezone: string | null;
	due_at: string | null;
	due_cycle: string | null;
	due_cycle_started_at: string | null;
};
type ItemOp = Exclude<Extract<Operation, { type: `item.${string}` }>, { type: 'item.toggle_tag' }>;
function reopen(row: ItemRow) {
	return Effect.gen(function* () {
		const sql = yield* SqliteClient.SqliteClient;
		const dueCycle = cycle(row.date);
		yield* sql`UPDATE items SET done=0,completed_at=NULL,add_count=add_count+1,added_at=${new Date().toISOString()},due_cycle=${dueCycle.id},due_cycle_started_at=${dueCycle.start} WHERE id=${row.id}`;
	});
}
function itemChangeSequence(uid: string) {
	return Effect.gen(function* () {
		const sql = yield* SqliteClient.SqliteClient;
		const [row] = yield* sql<{
			changed_seq: number;
		}>`SELECT changed_seq FROM items WHERE uid=${uid}`;
		return { changed_seq: row.changed_seq };
	});
}
export function applyItem(op: ItemOp, target?: ListRow) {
	return Effect.gen(function* () {
		const sql = yield* SqliteClient.SqliteClient;
		const requestedUid = 'uid' in op ? yield* freshUid(op.uid) : undefined;
		if (!target) return yield* unavailableList();
		if (op.type === 'item.add' || op.type === 'item.restore') {
			const itemUid = requestedUid ?? crypto.randomUUID();
			const name = yield* textField(op.name, 'Name');
			const key = itemNameKey(name);
			const [match] =
				yield* sql<ItemRow>`SELECT * FROM items WHERE list_id=${target.id} AND name_key=${key}`;
			if (match) {
				if (op.type === 'item.restore')
					return yield* new Refusal({
						code: 'undo_name_taken',
						message: 'Cannot undo: item name already exists'
					});
				if (!match.done)
					return yield* new Refusal({
						code: 'duplicate_active',
						message: `'${name}' is already on the list`,
						item_uid: match.uid
					});
				yield* reopen(match);
				return {
					item_uid: match.uid,
					outcome: 'restored' as const,
					...(yield* itemChangeSequence(match.uid))
				};
			}
			const [count] = yield* sql<{
				n: number;
			}>`SELECT COUNT(*) AS n FROM items WHERE list_id=${target.id}`;
			if (count.n >= 1000)
				return yield* new Refusal({
					code: 'too_many',
					message: 'A list can have at most 1000 items'
				});
			if (op.type === 'item.add') {
				yield* sql`INSERT INTO items(name,name_key,done,list_id,uid,added_at) VALUES (${name},${key},0,${target.id},${itemUid},${new Date().toISOString()})`;
				return {
					item_uid: itemUid,
					outcome: 'added' as const,
					...(yield* itemChangeSequence(itemUid))
				};
			}
			const due = yield* mergeDue(undated, op);
			const dueAt = yield* resolveDue(due);
			const dueCycle = cycle(due.date);
			const description = yield* textField(op.description, 'Description', false);
			yield* sql`INSERT INTO items(name,name_key,done,list_id,active_tags,description,quantity,completed_at,uid,date,due_time,due_timezone,due_at,due_cycle,due_cycle_started_at,add_count,added_at) VALUES (${name},${key},${Number(op.done)},${target.id},${JSON.stringify(op.tags)},${description},${Math.max(1, op.quantity)},${op.done ? op.completed_at : null},${itemUid},${due.date},${due.due_time},${due.due_timezone},${dueAt},${dueCycle.id},${dueCycle.start},${op.add_count ?? 1},${op.added_at ?? null})`;
			for (const picture of op.pictures ?? [])
				yield* sql`UPDATE item_pictures SET detached_at=NULL,item_id=(SELECT id FROM items WHERE uid=${itemUid}) WHERE uid=${uuid(picture)} AND list_id=${target.id} AND item_id IS NULL`;
			return { item_uid: itemUid, ...(yield* itemChangeSequence(itemUid)) };
		}
		const itemUid = uuid(op.item_uid);
		if (op.type === 'item.delete') {
			yield* sql`DELETE FROM items WHERE list_id=${target.id} AND uid=${itemUid}`;
			return {};
		}
		const [row] =
			yield* sql<ItemRow>`SELECT * FROM items WHERE list_id=${target.id} AND uid=${itemUid}`;
		if (!row)
			return yield* new Refusal({
				code: 'item_not_found',
				message: 'The item is no longer available.'
			});
		if (op.type === 'item.set_done') {
			const same = Boolean(row.done) === op.done;
			yield* version(op.base_seq, row.changed_seq, same);
			if (!same) {
				if (op.done)
					yield* sql`UPDATE items SET done=1,completed_at=${Temporal.Now.instant().toString({ fractionalSecondDigits: 6 })} WHERE id=${row.id}`;
				else yield* reopen(row);
			}
		} else if (op.type === 'item.quantity_delta') {
			const quantity = Math.max(1, (row.quantity ?? 1) + op.delta);
			if (row.quantity !== quantity)
				yield* sql`UPDATE items SET quantity=${quantity} WHERE id=${row.id}`;
		} else if (op.type === 'item.edit') {
			const name = yield* textField(op.name, 'Name');
			const description = yield* textField(op.description, 'Description');
			const quantity = op.quantity == null ? row.quantity : Math.max(1, op.quantity);
			const due = yield* mergeDue(row, op);
			const scheduleChanged =
				due.date !== row.date ||
				due.due_time !== row.due_time ||
				due.due_timezone !== row.due_timezone;
			const same =
				name === row.name &&
				description === (row.description ?? '') &&
				quantity === row.quantity &&
				!scheduleChanged;
			yield* version(op.base_seq, row.changed_seq, same);
			if (!same) {
				const dueAt = scheduleChanged ? yield* resolveDue(due) : row.due_at;
				const dueCycle = scheduleChanged
					? cycle(due.date)
					: { id: row.due_cycle, start: row.due_cycle_started_at };
				const key = itemNameKey(name);
				const clash =
					yield* sql`SELECT id FROM items WHERE list_id=${target.id} AND id!=${row.id} AND name_key=${key}`;
				if (clash.length)
					return yield* new Refusal({
						code: 'duplicate_name',
						message: `'${name}' already exists`
					});
				yield* sql`UPDATE items SET name=${name},name_key=${key},description=${description},quantity=${quantity},date=${due.date},due_time=${due.due_time},due_timezone=${due.due_timezone},due_at=${dueAt},due_cycle=${dueCycle.id},due_cycle_started_at=${dueCycle.start} WHERE id=${row.id}`;
			}
		}
		return yield* itemChangeSequence(itemUid);
	});
}

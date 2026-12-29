import { newId } from './ids';
import { rowOf } from './rebase';
import type { ActionResult, Failure } from './result';
import type { RoomStore } from './room-store.svelte';
import type {
	HideDone,
	Item,
	ItemAddResult,
	ItemRestoreResult,
	List,
	ListCreateResult,
	Op,
	SentOp,
	TagSettings
} from './types';

type ListRef = Pick<List, 'uid'>;
type ItemRef = Pick<Item, 'uid' | 'list_uid'>;

/** Builds room operations. RoomHandle decides when and how to send them. */
export abstract class RoomEdits {
	abstract readonly store: RoomStore;
	protected abstract guardEdit(): Failure | null;
	protected abstract submitEdit<R = Record<string, never>>(
		op: Op,
		onQueued?: (sent: SentOp) => void
	): Promise<ActionResult<R>>;
	protected abstract submitOnline<R = Record<string, never>>(op: Op): Promise<ActionResult<R>>;

	/** Deleted items, kept so `restoreItem` can bring them back. */
	readonly #deleted = new Map<string, Item>();

	protected clearUndoHistory(): void {
		this.#deleted.clear();
	}

	/**
	 * Sends a refused change again as a new op, based on the row's current
	 * `changed_seq` (R2, "Save mine anyway"). The entry leaves the Not saved list.
	 */
	saveMineAnyway(id: number): Promise<ActionResult> {
		const blocked = this.guardEdit();
		if (blocked) return Promise.resolve(blocked);
		const change = this.store.notSaved.find((item) => item.id === id);
		const seq = change ? this.store.knownSeq(rowOf(change.op) ?? '') : undefined;
		if (!change || seq === undefined) {
			return Promise.resolve({
				ok: false,
				code: 'unavailable',
				message: 'This change can no longer be saved.'
			});
		}
		const body: Partial<SentOp> = { ...change.op };
		delete body.op_id;
		if (change.retryOpId) {
			return Promise.resolve({
				ok: false,
				code: 'retry_pending',
				message: 'This change is already being retried.'
			});
		}
		return this.submitEdit({ ...body, base_seq: seq } as Op, (sent) => {
			this.store.markNotSavedRetry(id, sent.op_id);
		});
	}

	renameRoom(name: string): Promise<ActionResult> {
		return this.submitEdit({ type: 'room.rename', name });
	}

	// Lists

	/** Needs a connection: the new list gets its address from the server. */
	createList(name: string): Promise<ActionResult<ListCreateResult>> {
		return this.submitOnline({ type: 'list.create', name, uid: newId() });
	}

	renameList(list: Pick<List, 'uid' | 'changed_seq'>, name: string): Promise<ActionResult> {
		return this.submitEdit({
			type: 'list.rename',
			list_uid: list.uid,
			name,
			base_seq: list.changed_seq
		});
	}

	deleteList(list: ListRef): Promise<ActionResult> {
		return this.submitEdit({ type: 'list.delete', list_uid: list.uid });
	}

	addListTag(list: ListRef, tag: string): Promise<ActionResult> {
		return this.submitEdit({ type: 'list.tag_add', list_uid: list.uid, tag });
	}

	removeListTag(list: ListRef, tag: string): Promise<ActionResult> {
		return this.submitEdit({ type: 'list.tag_remove', list_uid: list.uid, tag });
	}

	/** Sends only the changed tag settings. */
	setTagSettings(
		list: ListRef,
		changes: Partial<Pick<TagSettings, 'mode' | 'show_on_items' | 'only_item_tags'>>
	): Promise<ActionResult> {
		return this.submitEdit({ type: 'list.tag_settings', list_uid: list.uid, ...changes });
	}

	/** Sets a tag's color (0 to 6), or clears it with null. */
	setTagColor(list: ListRef, tag: string, color: number | null): Promise<ActionResult> {
		return this.submitEdit({ type: 'list.tag_color', list_uid: list.uid, tag, color });
	}

	/** Renames a tag on the list and on every item of the list, in one write. */
	renameListTag(list: ListRef, tag: string, newTag: string): Promise<ActionResult> {
		return this.submitEdit({ type: 'list.tag_rename', list_uid: list.uid, tag, new_tag: newTag });
	}

	/** Sends only the changed hide-done fields. */
	setVisibility(list: ListRef, changes: Partial<HideDone>): Promise<ActionResult> {
		return this.submitEdit({ type: 'list.visibility', list_uid: list.uid, ...changes });
	}

	// Items

	/** Add-or-restore: outcome is `added` or `restored` for a checked item. */
	addItem(list: ListRef, name: string): Promise<ActionResult<ItemAddResult>> {
		return this.submitEdit({ type: 'item.add', list_uid: list.uid, name, uid: newId() });
	}

	/** `item` is the item as shown: its `changed_seq` is the state the user saw. */
	setDone(item: ItemRef & Pick<Item, 'changed_seq'>, done: boolean): Promise<ActionResult> {
		return this.submitEdit({
			type: 'item.set_done',
			...itemKeys(item),
			done,
			base_seq: item.changed_seq
		});
	}

	changeQuantity(item: ItemRef, delta: number): Promise<ActionResult> {
		return this.submitEdit({ type: 'item.quantity_delta', ...itemKeys(item), delta });
	}

	editItem(
		item: ItemRef & Pick<Item, 'changed_seq'>,
		changes: {
			name: string;
			description: string;
			quantity?: number | null;
			date?: string | null;
			due_time?: string | null;
			due_timezone?: string | null;
		}
	): Promise<ActionResult> {
		return this.submitEdit({
			type: 'item.edit',
			...itemKeys(item),
			...changes,
			base_seq: item.changed_seq
		});
	}

	/** `active` is the wanted state: the tag is off now, so the op turns it on (or back). */
	toggleItemTag(item: ItemRef & Pick<Item, 'tags'>, tag: string): Promise<ActionResult> {
		return this.setItemTag(item, tag, !item.tags.includes(tag));
	}

	setItemTag(item: ItemRef, tag: string, active: boolean): Promise<ActionResult> {
		return this.submitEdit({ type: 'item.toggle_tag', ...itemKeys(item), tag, active });
	}

	/** Deletes an item and keeps its data so `restoreItem(item.uid)` can undo it. */
	deleteItem(item: Item): Promise<ActionResult> {
		const blocked = this.guardEdit();
		if (blocked) return Promise.resolve(blocked);
		this.#deleted.set(item.uid, this.store.item(item.uid) ?? item);
		return this.submitEdit({ type: 'item.delete', ...itemKeys(item) });
	}

	/** Undo of `deleteItem`: a new item (new uid) with the kept data. */
	async restoreItem(itemUid: string): Promise<ActionResult<ItemRestoreResult>> {
		const blocked = this.guardEdit();
		if (blocked) return blocked;
		const item = this.#deleted.get(itemUid);
		if (!item) {
			return { ok: false, code: 'undo_unavailable', message: 'There is nothing to undo.' };
		}
		const result = await this.submitEdit<ItemRestoreResult>({
			type: 'item.restore',
			list_uid: item.list_uid,
			uid: newId(),
			name: item.name,
			done: item.done,
			tags: item.tags,
			description: item.description,
			quantity: item.quantity,
			completed_at: item.completed_at,
			date: item.date,
			due_time: item.due_time,
			due_timezone: item.due_timezone,
			add_count: item.add_count,
			added_at: item.added_at,
			pictures: item.pictures
		});
		if (result.ok) this.#deleted.delete(itemUid);
		return result;
	}
}

function itemKeys(item: ItemRef) {
	return { list_uid: item.list_uid, item_uid: item.uid };
}

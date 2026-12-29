<!--
	The list itself: header, options, tags, the add field and the items, with
	every edit. The room's list page and the share-link page both show it; a
	share link shows the way back to the room and "Reset share link" only to
	browsers that have access to the room.
-->
<script lang="ts">
	import { PERSONAL_REMINDER_SETTINGS_ENABLED } from '#lib/reminders/personal-reminders.ts';
	import {
		type HideDone,
		type Item,
		type ItemSortChoice,
		type List,
		type RoomHandle,
		type TagMode
	} from '#lib/data/index.ts';
	import { page } from '$app/state';
	import { onMount, tick } from 'svelte';
	import { deviceZone, loadDeviceZone } from '#lib/reminders/device-zone.svelte.ts';
	import BottomBar from '#lib/ui/BottomBar.svelte';
	import LoadError from '#lib/ui/LoadError.svelte';
	import { showUndoToast } from '#lib/ui/undo-toast.ts';
	import type { ToastKind } from '#lib/ui/toasts.svelte.ts';
	import { toasts } from '#lib/ui/toasts.svelte.ts';
	import AddItem from './AddItem.svelte';
	import DueCenter from './DueCenter.svelte';
	import PolicyEditor from '#lib/reminders/PolicyEditor.svelte';
	import ItemDialog from './ItemDialog.svelte';
	import ItemRow from './ItemRow.svelte';
	import ListHeader from './ListHeader.svelte';
	import ListMenu from './ListMenu.svelte';
	import ListOptions from './ListOptions.svelte';
	import ListTags from './ListTags.svelte';
	import Icon from '#lib/ui/Icon.svelte';
	import { noteLinks } from '#lib/note-links.ts';
	import { readReveal } from './reveal.ts';
	import {
		addFeedback,
		checkFeedback,
		itemEditBase,
		loadItemSort,
		loadShowQuantities,
		saveItemSort,
		saveShowQuantities
	} from './items.ts';
	import { activeFilters } from './tags.ts';
	import { HIDE_HOLD_MS, HOLD_MS } from './hold-order.ts';
	import { guardMovingRows } from './moving-rows.ts';
	import { visibleItems as rowsToShow, withHeldItems } from './visible-items.ts';
	import { flip } from 'svelte/animate';

	let {
		room,
		list,
		roomHref,
		canReset,
		onReset,
		roomDue = false
	}: {
		room: RoomHandle;
		list: List;
		/** The back link; null on a share link without room access. */
		roomHref: string | null;
		/** Room members may reset the share link. */
		canReset: boolean;
		/** Called with the new share token after a reset. */
		onReset?: (token: string) => void;
		/** The due bell may show the whole room (the room's list page only, never a share link). */
		roomDue?: boolean;
	} = $props();

	onMount(() => (roomDue ? loadDeviceZone(room) : undefined));

	// Edits may start offline (they are queued). Sharing and resets need the server.
	const canEdit = $derived(room.store.canEdit);
	const online = $derived(room.store.canWrite);
	let optionsOpen = $state(false);
	let optionsPanel = $state<HTMLDivElement>();

	// Options open at the top of the list, far from the button in the bottom
	// bar: bring them into view so the tap visibly does something.
	async function toggleOptions() {
		optionsOpen = !optionsOpen;
		if (!optionsOpen) return;
		await tick();
		optionsPanel?.scrollIntoView({ block: 'start' });
	}
	let listRemindersOpen = $state(false);
	let searchText = $state('');
	// "Show quantities": personal, saved per list in this browser.
	// A writable `$derived`: read again when the list changes, set by the switch.
	const listUid = $derived(list.uid);
	let showQuantities = $derived(loadShowQuantities(listUid));
	function setShowQuantities(on: boolean) {
		showQuantities = on;
		saveShowQuantities(listUid, on);
	}
	// "Sort": personal too, saved per list in this browser (name A–Z by default).
	let itemSort = $derived(loadItemSort(listUid));
	function setItemSort(choice: ItemSortChoice) {
		releaseRows();
		itemSort = choice;
		saveItemSort(listUid, choice.id);
	}
	/** The item in the edit dialog, as it was when the dialog opened. */
	let editing = $state.raw<Item | null>(null);
	/** The tag chips the items are filtered by, all must match (page state, as in NiceGUI). */
	let chosenTags = $state<string[]>([]);
	const filterTags = $derived(activeFilters(chosenTags, list.tags));
	/**
	 * Rows checked or unchecked lately keep their place on screen until the
	 * taps settle (`HOLD_MS` after the last one, or `HIDE_HOLD_MS` when checked
	 * items are hidden). `shown` is the order on
	 * screen when the hold began, and `uids` are the held rows.
	 */
	let hold = $state.raw<{ listUid: string; shown: string[]; uids: Set<string> } | null>(null);
	let settleTimer: ReturnType<typeof setTimeout> | undefined;
	$effect(() => () => clearTimeout(settleTimer));

	/** Keeps a checked or unchecked row in place, and waits for the taps to settle. */
	function holdRow(uid: string) {
		const shown = currentHold?.shown ?? visibleItems.map((item) => item.uid);
		hold = { listUid: list.uid, shown, uids: new Set([...(currentHold?.uids ?? []), uid]) };
		clearTimeout(settleTimer);
		const wait = list.hide_done.mode === 'all' ? HIDE_HOLD_MS : HOLD_MS;
		settleTimer = setTimeout(() => (hold = null), wait);
	}

	/** Ends the hold at once, for a change the user asked for (sort, filter, hiding). */
	function releaseRows() {
		clearTimeout(settleTimer);
		hold = null;
	}

	/** Rows slide to their new place in 150 ms, or not at all with "Reduce motion" (app.css does not reach this). */
	const rowFlip = {
		duration: globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ? 0 : 150
	};

	// "Hide after N days" depends on the clock, so the visible items are
	// worked out again every minute (NiceGUI does the same).
	let now = $state(new Date());
	$effect(() => {
		const timer = setInterval(() => (now = new Date()), 60_000);
		return () => clearInterval(timer);
	});
	const currentHold = $derived(hold?.listUid === list.uid ? hold : null);
	// Checked items the hide-done rule hides (not search or tag filters). Only
	// checked items are ever hidden, and a held row still shows.
	const hiddenChecked = $derived.by(() => {
		const all = room.store.itemsOf(list.uid);
		const kept = room.store.visibleItemsOf(list.uid, now);
		return all.length - withHeldItems(all, kept, currentHold?.uids).length;
	});
	const hiddenText = $derived(
		`${hiddenChecked} ${hiddenChecked === 1 ? 'checked item' : 'checked items'} hidden`
	);

	/** The rows on screen; the rules are in visible-items.ts. */
	const visibleItems = $derived(
		rowsToShow({
			all: room.store.itemsOf(list.uid),
			notHidden: () => room.store.visibleItemsOf(list.uid, now),
			searchText,
			// Typing filters the list only for a saved or unconfirmed view; online it
			// only suggests (also while access is briefly being revalidated).
			filtersBySearch: room.store.unconfirmedView,
			tags: filterTags,
			sort: itemSort,
			hold: currentHold
		})
	);

	// A touch just after the rows moved does nothing (see moving-rows.ts).
	let itemsElement = $state<HTMLUListElement>();
	let rowGuard: ReturnType<typeof guardMovingRows> | undefined;
	$effect(() => {
		if (!itemsElement) return;
		const guard = guardMovingRows(itemsElement);
		rowGuard = guard;
		return () => guard.stop();
	});
	$effect(() => rowGuard?.rowsChanged(visibleItems.map((item) => item.uid)));

	async function addItem(target: List, name: string): Promise<boolean> {
		const result = await room.addItem(target, name);
		if (result.ok) {
			if (result.pending) {
				toasts.show('Queued; the server will check this item when online.', 'info');
			} else {
				const feedback = addFeedback(result.result.outcome, name);
				toasts.show(feedback.message, feedback.kind);
			}
			return true;
		}
		// A rejection is shown by the store as a toast. NiceGUI clears the
		// field also when the item is already on the list.
		return result.code === 'duplicate_active';
	}

	/**
	 * Checks or unchecks at once and says which item, with "Undo": when
	 * someone else changes the list at the same moment, a tap can land on
	 * the wrong item.
	 */
	function toggle(item: Item, done: boolean) {
		holdRow(item.uid);
		const handle = room;
		offerUndo(handle, checkFeedback(item.name, done), handle.setDone(item, done), () =>
			undoToggle(handle, item, done)
		);
	}

	/**
	 * Offers "Undo" for a change that already started. The toast goes away
	 * when the change fails. "Undo" works only while the room can be edited.
	 */
	function offerUndo(
		handle: RoomHandle,
		toast: { message: string; kind?: ToastKind },
		change: Promise<{ ok: boolean }>,
		undo: () => unknown
	) {
		showUndoToast({
			...toast,
			request: change,
			canUndo: () => handle.store.canEdit,
			undo
		});
	}

	/** Sets the item back, unless it is gone or already back (someone else). */
	function undoToggle(handle: RoomHandle, item: Item, done: boolean) {
		const current = handle.store.itemsOf(item.list_uid).find((i) => i.uid === item.uid);
		if (current && current.done === done) {
			holdRow(item.uid);
			void handle.setDone(current, !done);
		}
	}

	function changeQuantity(item: Item, delta: number) {
		void room.changeQuantity(item, delta);
	}

	function toggleTag(item: Item, tag: string) {
		void room.toggleItemTag(item, tag);
	}

	/** Removes every tag from the filter, so all items show again. */
	function clearFilter() {
		releaseRows();
		chosenTags = [];
	}

	// A tap in the due bell opens this list with the item shown (`?item=…`).
	// It clears the tag filter and the add-field search, then scrolls to the
	// item and focuses it. Runs once per tap, never on live updates.
	let handledReveal = '';
	let revealMissing = $state(false);
	/** What the last reveal cleared to show its item, named in a status; empty when nothing was cleared. */
	let revealCleared = $state('');
	const reveal = $derived(readReveal(page.url.searchParams));
	$effect(() => {
		const current = reveal;
		if (!current || current.key === handledReveal || room.store.status !== 'ready') return;
		handledReveal = current.key;
		const target = room.store.item(current.uid);
		revealMissing = !target || target.list_uid !== list.uid;
		if (revealMissing) return;
		revealMissing = false;
		revealCleared = [
			chosenTags.length > 0 ? 'the tag filter' : '',
			searchText !== '' ? 'the search' : ''
		]
			.filter(Boolean)
			.join(' and ');
		releaseRows();
		chosenTags = [];
		searchText = '';
		void tick().then(() => {
			const row = document.querySelector<HTMLElement>(
				`[data-item-uid="${CSS.escape(current.uid)}"]`
			);
			if (!row) {
				revealMissing = true;
				return;
			}
			row.scrollIntoView({ block: 'center' });
			row.querySelector<HTMLButtonElement>('button.name')?.focus();
		});
	});

	/** Adds the tag to the filter, or removes it when it is already there. */
	function toggleFilter(tag: string) {
		releaseRows();
		chosenTags = chosenTags.includes(tag)
			? chosenTags.filter((chosen) => chosen !== tag)
			: [...chosenTags, tag];
	}

	async function addTag(target: List, tag: string): Promise<boolean> {
		// The chip shows at once; a rejection is shown by the store as a toast.
		const result = await room.addListTag(target, tag);
		return result.ok;
	}

	/** Deletes at once and offers "Undo" for a few seconds, like item deletes. */
	function deleteTag(target: List, tag: string) {
		chosenTags = chosenTags.filter((chosen) => chosen !== tag);
		const handle = room;
		const assigned = handle.store.itemsOf(target.uid).filter((item) => item.tags.includes(tag));
		const removed = handle.removeListTag(target, tag);
		offerUndo(handle, { message: `Deleted tag ${tag}` }, removed, async () => {
			if ((await removed).ok) await undoDeleteTag(handle, target, tag, assigned);
		});
	}

	async function undoDeleteTag(handle: RoomHandle, target: List, tag: string, assigned: Item[]) {
		const result = await handle.addListTag(target, tag);
		if (!result.ok) return;
		const current = handle.store.list(target.uid);
		if (!current) return;

		// Re-adding the name does not restore assignments. Set the tag on the
		// saved items explicitly, without replacing a newer single-tag choice.
		const restores = assigned.flatMap(({ uid }) => {
			const item = handle.store.item(uid);
			if (!item || item.tags.includes(tag)) return [];
			if (current.tag_settings.mode === 'single' && item.tags.length > 0) return [];
			return [handle.setItemTag(item, tag, true)];
		});
		if ((await Promise.all(restores)).every(({ ok }) => ok)) {
			toasts.show(`Restored tag ${tag}`, 'success');
		}
	}

	/** Renames the tag everywhere in one write. Keeps the filter on the new name. */
	async function renameTag(target: List, tag: string, name: string): Promise<boolean> {
		const result = await room.renameListTag(target, tag, name);
		if (result.ok) {
			const renamed = name.trim();
			chosenTags = chosenTags.map((chosen) => (chosen === tag ? renamed : chosen));
		}
		return result.ok;
	}

	function setColor(target: List, tag: string, index: number) {
		void room.setTagColor(target, tag, index);
	}

	/** Switching to one tag per item: the server keeps each item's first tag. */
	function setTagSettings(
		target: List,
		changes: { mode?: TagMode; show_on_items?: boolean; only_item_tags?: boolean }
	) {
		void room.setTagSettings(target, changes);
	}

	function setHideDone(target: List, changes: Partial<HideDone>) {
		releaseRows();
		void room.setVisibility(target, changes);
	}

	async function saveItem(
		item: Item,
		changes: {
			name: string;
			description: string;
			quantity: number;
			date: string | null;
			due_time: string | null;
			due_timezone: string | null;
		}
	) {
		// Tag chips save immediately. Their settled row version must not make
		// this dialog conflict with itself. Keep the opening base if any other
		// field changed, so another user's edit is still protected.
		const base = itemEditBase(item, room.store.item(item.uid));
		const result = await room.editItem(base, changes);
		// A blank or duplicate name keeps the dialog open to fix it (the store
		// shows why). It closes when the item or the list is gone.
		if (result.ok || result.code === 'item_not_found' || result.code === 'list_unavailable') {
			editing = null;
		}
	}

	async function deletePicture(uid: string) {
		const result = await room.deletePicture(uid);
		if (!result.ok) toasts.show(result.message, 'danger');
	}

	/** Deletes at once and offers "Undo" for a few seconds. */
	function deleteItem(item: Item) {
		editing = null;
		const handle = room;
		offerUndo(handle, { message: `Deleted ${item.name}` }, handle.deleteItem(item), () =>
			undoDelete(handle, item)
		);
	}

	async function undoDelete(handle: RoomHandle, item: Item) {
		const result = await handle.restoreItem(item.uid);
		if (result.ok) toasts.show(`Restored ${item.name}`, 'success');
		// "Cannot undo: item name already exists" comes from the store.
		else if (result.code === 'undo_unavailable') toasts.show(result.message, 'warning');
	}
</script>

<ListHeader name={list.name} {roomHref}>
	{#snippet menu()}
		<ListMenu {room} {list} canReset={canReset && online} {onReset} />
	{/snippet}
</ListHeader>
{#if room.store.error && !(room.store.showsOfflineNotice && room.store.unreachable)}
	<!-- The items below may be out of date; they stay usable. -->
	<LoadError
		title="Could not load the latest changes."
		detail={room.store.error}
		onRetry={() => room.store.refresh()}
	/>
{/if}
{#if optionsOpen}
	<div bind:this={optionsPanel}></div>
	<ListOptions
		bind:showQuantities={() => showQuantities, setShowQuantities}
		sort={itemSort}
		onSort={setItemSort}
		hideDone={list.hide_done}
		tagSettings={list.tag_settings}
		tags={list.tags}
		items={room.store.itemsOf(list.uid)}
		{canEdit}
		onHideDone={(changes) => setHideDone(list, changes)}
		onTagSettings={(changes) => setTagSettings(list, changes)}
		onTagColor={(tag, index) => setColor(list, tag, index)}
		onAddTag={(tag) => addTag(list, tag)}
		onDeleteTag={(tag) => deleteTag(list, tag)}
	/>
	{#if PERSONAL_REMINDER_SETTINGS_ENABLED && roomDue}<button
			type="button"
			onclick={() => (listRemindersOpen = true)}>Personal list reminders</button
		>{/if}
{/if}
{#if listRemindersOpen && roomDue}<PolicyEditor
		{room}
		scope="list"
		uid={list.uid}
		onClose={() => (listRemindersOpen = false)}
	/>{/if}
<ListTags
	tags={list.tags}
	filter={filterTags}
	tagSettings={list.tag_settings}
	{optionsOpen}
	{canEdit}
	onToggleFilter={toggleFilter}
	onClear={clearFilter}
	onRename={(tag, name) => renameTag(list, tag, name)}
	onDelete={(tag) => deleteTag(list, tag)}
	onColor={(tag, index) => setColor(list, tag, index)}
/>
{#if revealMissing}
	<p class="hidden-count" role="status">
		That item is no longer on this list. Its date may have changed, or it was deleted.
	</p>
{:else if revealCleared}
	<p class="hidden-count" role="status">Showing the item. Cleared {revealCleared}.</p>
{/if}
<ul class="items" bind:this={itemsElement}>
	<!-- Hide checked items first (on the whole list), then filter by tag. -->
	{#each visibleItems as item (item.uid)}
		<!-- The row's <li> is here, not in ItemRow: Svelte animates only elements. -->
		<li animate:flip={rowFlip} data-item-uid={item.uid}>
			<ItemRow
				zone={roomDue ? deviceZone(room) : undefined}
				{item}
				showQuantity={showQuantities}
				showDelete={optionsOpen}
				{canEdit}
				listTags={list.tags}
				tagSettings={list.tag_settings}
				unsent={room.store.isUnsent(`item:${item.uid}`)}
				onToggle={(done) => toggle(item, done)}
				onQuantity={(delta) => changeQuantity(item, delta)}
				onTag={(tag) => toggleTag(item, tag)}
				onOpen={() => (editing = item)}
				onDelete={() => deleteItem(item)}
			/>
		</li>
	{/each}
</ul>
{#if room.store.status === 'ready' && room.store.itemsOf(list.uid).length === 0}
	<p class="empty">No items yet. Type below to add.</p>
{/if}
{#if hiddenChecked > 0}
	<p class="hidden-count">{hiddenText}</p>
{/if}
{#if filterTags.length > 0 && visibleItems.length === 0}
	<p class="hidden-count">No items match all selected tags.</p>
{/if}
<!-- The bottom bar, within thumb reach: the due bell (rarely used) on the
     left, Add or Search in the centre and Options on the right. While the
     phone keyboard is open, the bell and Options hide and the field takes the
     width. A laptop has no on-screen keyboard, so they stay there. -->
<BottomBar>
	<div class="controls">
		<div class="side">
			<DueCenter {room} listUid={list.uid} roomScope={roomDue} />
		</div>
		<div class="field">
			<AddItem
				items={room.store.itemsOf(list.uid)}
				{canEdit}
				bind:text={searchText}
				onAdd={(name) => addItem(list, name)}
			/>
		</div>
		<div class="side">
			<button
				class="options"
				class:open={optionsOpen}
				type="button"
				aria-label={optionsOpen ? 'Done' : 'Options'}
				aria-expanded={optionsOpen}
				onclick={toggleOptions}
			>
				<Icon name={optionsOpen ? 'check' : 'tune'} />
			</button>
		</div>
	</div>
</BottomBar>
{#if editing}
	{@const item = editing}
	<!-- The text fields start from `item`; the tag chips follow the live item, as they save at once. -->
	{@const live = room.store.item(item.uid) ?? item}
	<!-- The server finds a picture only for a link in the note that it has. -->
	{@const sentLinks = noteLinks(room.store.server.items.get(item.uid)?.description ?? '')}
	<ItemDialog
		{item}
		reminderRoom={roomDue ? room : undefined}
		itemTags={live.tags}
		tags={list.tags}
		tagSettings={list.tag_settings}
		pictures={live.pictures.map((uid) => ({ uid, src: room.pictureUrl(uid) }))}
		links={noteLinks(live.description).map((href) => ({
			href,
			src: sentLinks.includes(href) ? room.linkPictureUrl(live, href) : null
		}))}
		{canEdit}
		{online}
		onAddPicture={(picture) => room.addPicture(live, picture)}
		onDeletePicture={deletePicture}
		onSave={(changes) => saveItem(item, changes)}
		onTag={(tag) => toggleTag(live, tag)}
		onDelete={() => deleteItem(item)}
		onClose={() => (editing = null)}
	/>
{/if}

<style>
	/* Suggestions span the whole bar, not only the pill. */
	.controls {
		position: relative;
		display: flex;
		align-items: center;
		gap: 0.5rem;
	}

	.field {
		flex: 1;
		min-width: 0;
	}

	.field :global(.add) {
		position: static;
	}

	:global(:root[data-keyboard]) .side {
		display: none;
	}

	/* Round side buttons, like the Add pill. */
	.side :global(button) {
		width: var(--touch);
		height: var(--touch);
		border: 1px solid var(--control-border);
		border-radius: 50%;
		background: var(--surface);
		box-shadow: var(--shadow);
	}

	.options {
		display: grid;
		place-items: center;
		padding: 0;
		color: var(--text);
	}

	.options.open {
		border-color: var(--primary);
		background: var(--primary);
		color: var(--primary-text);
	}

	.items {
		list-style: none;
		margin: 0;
		padding: 0;
	}

	.hidden-count,
	.empty {
		margin: var(--gap) 0 0;
		text-align: center;
		color: var(--text-muted);
	}
</style>

<!--
	The lists of a room, with rename and delete, and "Add New List" in the
	bottom bar, within thumb reach. Texts match
	the NiceGUI room page. Rejected changes (such as a duplicate name) come
	back as `store.notice`; the room page shows those as toasts.
-->
<script lang="ts">
	import { onMount } from 'svelte';
	import { deviceZone, loadDeviceZone } from '#lib/reminders/device-zone.svelte.ts';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import type { List, RoomHandle } from '#lib/data/index.ts';
	import BottomBar from '#lib/ui/BottomBar.svelte';
	import ConfirmDialog from '#lib/ui/ConfirmDialog.svelte';
	import Icon from '#lib/ui/Icon.svelte';
	import NameDialog from '#lib/ui/NameDialog.svelte';
	import NeedsConnection from '#lib/ui/NeedsConnection.svelte';
	import UnsentMark from '#lib/ui/UnsentMark.svelte';
	import { toasts } from '#lib/ui/toasts.svelte.ts';
	import { dueClock } from '#lib/list/due-clock.svelte.ts';
	import { dueTally } from '#lib/list/due-reminders.ts';

	let { room }: { room: RoomHandle } = $props();
	const now = $derived(dueClock.now);
	onMount(() => loadDeviceZone(room));
	/** Unchecked items overdue, due today or due tomorrow in a list (see due-reminders.ts). */
	function listDue(listUid: string) {
		return dueTally(room.store.itemsOf(listUid), now, deviceZone(room));
	}
	/** Creating a list needs the server (it gets its address there). */
	const online = $derived(room.store.canWrite);
	const addHintId = $props.id();

	// Which dialog is open. `$state.raw` stores the list object as it is,
	// without making it deeply reactive (we never change it in place).
	let creating = $state(false);
	let renaming = $state.raw<List | null>(null);
	let deleting = $state.raw<List | null>(null);

	async function createList(name: string) {
		const result = await room.createList(name);
		if (!result.ok) return; // The store shows why, as a toast.
		creating = false;
		// An existing name (ignoring case) opens the existing list, and says so.
		if (result.result.created) toasts.show('List created', 'success');
		else toasts.show('Opened existing list', 'info');
		await goto(resolve('/room/[slug]/list/[list]', { slug: room.slug, list: result.result.slug }));
	}

	async function renameList(list: List, name: string) {
		const result = await room.renameList(list, name);
		if (!result.ok) {
			// Keep the dialog open to fix the name, unless the list is gone.
			if (result.code === 'list_unavailable') renaming = null;
			return;
		}
		renaming = null;
		toasts.show(`Updated ${room.store.list(list.uid)?.name ?? name.trim()}`, 'success');
	}

	async function deleteList(list: List) {
		const result = await room.deleteList(list);
		deleting = null;
		if (result.ok) toasts.show(`Deleted '${list.name}'`, 'danger');
	}
</script>

{#if room.store.lists.length === 0}
	<p class="muted empty">No lists yet. Create your first one!</p>
{:else}
	<ul class="list-rows">
		<!-- `(list.uid)` is the key: Svelte uses it to match rows when the order changes. -->
		{#each room.store.lists as list (list.uid)}
			<li class="card list-row">
				<a
					class="list-row-link"
					href={resolve('/room/[slug]/list/[list]', { slug: room.slug, list: list.slug })}
					><span>{list.name}</span></a
				>
				{#if room.store.isUnsent(`list:${list.uid}`)}
					<UnsentMark />
				{/if}
				{#if listDue(list.uid).count > 0}
					{@const due = listDue(list.uid)}
					<span class="due" class:overdue={due.overdue > 0}>
						{due.count} due{due.overdue > 0 ? `, ${due.overdue} overdue` : ''}
					</span>
				{/if}
				<button
					class="icon"
					type="button"
					aria-label="Rename {list.name}"
					disabled={!room.store.canEdit}
					onclick={() => (renaming = list)}
				>
					<Icon name="edit" />
				</button>
				<button
					class="icon delete"
					type="button"
					aria-label="Delete {list.name}"
					disabled={!room.store.canEdit}
					onclick={() => (deleting = list)}
				>
					<Icon name="delete" />
				</button>
			</li>
		{/each}
	</ul>
{/if}

<!-- "Add New List" sits at the bottom of the screen, within thumb reach. -->
<BottomBar>
	<button
		class="outline add"
		type="button"
		disabled={!online}
		title={online ? undefined : 'Needs a connection'}
		aria-describedby={online ? undefined : addHintId}
		onclick={() => (creating = true)}
	>
		<Icon name="add" />
		Add New List
	</button>
	<NeedsConnection id={addHintId} show={!online} />
</BottomBar>

{#if creating}
	<NameDialog
		title="New List"
		label="List name"
		saveDisabled={!online}
		onSave={createList}
		onClose={() => (creating = false)}
	/>
{/if}

{#if renaming}
	{@const list = renaming}
	<NameDialog
		title="Edit '{list.name}'"
		label="List Name"
		initial={list.name}
		saveDisabled={!room.store.canEdit}
		onSave={(name) => renameList(list, name)}
		onClose={() => (renaming = null)}
	/>
{/if}

{#if deleting}
	{@const list = deleting}
	<ConfirmDialog
		question="Delete '{list.name}' and its {room.store.itemsOf(list.uid).length} items?"
		confirmLabel="Delete"
		confirmDisabled={!room.store.canEdit}
		onConfirm={() => deleteList(list)}
		onClose={() => (deleting = null)}
	/>
{/if}

<style>
	.add {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 0.5rem;
		width: 100%;
		margin: 0.5rem 0;
		color: var(--primary);
		font-weight: 600;
	}

	/* The bottom bar's compact look: a pill floating over the list. */
	:global(.compact) .add {
		margin: 0;
		border-color: var(--control-border);
		border-radius: calc(var(--touch) / 2);
		box-shadow: var(--shadow);
	}

	.empty {
		font-style: italic;
		text-align: center;
	}

	.icon {
		padding: 0;
		display: grid;
		place-items: center;
		color: var(--text-muted);
	}

	.icon.delete {
		color: var(--danger);
	}

	/* The list's due count: text first, red only when something is overdue. */
	.due {
		flex-shrink: 0;
		color: var(--primary);
		font-size: 0.8rem;
		font-weight: 700;
	}

	.due.overdue {
		color: var(--danger);
	}
</style>

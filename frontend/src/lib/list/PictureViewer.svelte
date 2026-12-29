<!--
	One picture, as large as the screen allows, with "Delete picture". A deleted
	picture cannot come back, so the button asks first.
-->
<script lang="ts">
	import ConfirmDialog from '#lib/ui/ConfirmDialog.svelte';
	import Dialog from '#lib/ui/Dialog.svelte';

	let {
		src,
		canDelete,
		onDelete,
		onClose
	}: {
		src: string;
		canDelete: boolean;
		onDelete: () => Promise<void>;
		onClose: () => void;
	} = $props();

	let asking = $state(false);
</script>

{#if asking}
	<ConfirmDialog
		question="Delete picture?"
		detail="This cannot be undone."
		confirmLabel="Delete"
		confirmDisabled={!canDelete}
		onConfirm={async () => {
			await onDelete();
			onClose();
		}}
		onClose={() => (asking = false)}
	/>
{:else}
	<Dialog title="Picture" wide focusBox {onClose}>
		<img {src} alt="Enlarged" />
		<div class="actions">
			<button class="danger" type="button" disabled={!canDelete} onclick={() => (asking = true)}
				>Delete picture</button
			>
			<button type="button" onclick={onClose}>Close</button>
		</div>
	</Dialog>
{/if}

<style>
	img {
		display: block;
		max-width: 100%;
		max-height: 70dvh;
		margin: 0 auto 1rem;
		border-radius: var(--radius);
	}
</style>

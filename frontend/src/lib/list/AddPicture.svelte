<!--
	The "add picture" button of the item editor. It disappears when the item is
	full. Pictures are added at once, not on Save. `compact` shows only the icon.
-->
<script lang="ts">
	import { MAX_ITEM_PICTURES } from '#lib/picture-limits.ts';
	import Icon from '#lib/ui/Icon.svelte';
	import { toasts } from '#lib/ui/toasts.svelte.ts';
	import { shrinkPicture } from './shrink-picture.ts';

	let {
		count,
		online,
		compact = false,
		hintId,
		onAdd
	}: {
		/** How many pictures the item has now. */
		count: number;
		online: boolean;
		compact?: boolean;
		/** The id of the "Needs a connection" text, shown while offline. */
		hintId: string;
		onAdd: (picture: Blob) => Promise<{ ok: true } | { ok: false; message: string }>;
	} = $props();

	let input = $state<HTMLInputElement>();
	let adding = $state(false);
	const free = $derived(MAX_ITEM_PICTURES - count);

	async function add() {
		const chosen = [...(input?.files ?? [])];
		// Choosing the same file again must also raise a change event.
		if (input) input.value = '';
		if (chosen.length === 0 || adding) return;
		if (chosen.length > free) {
			toasts.show(`An item can have at most ${MAX_ITEM_PICTURES} pictures.`, 'warning');
		}
		adding = true;
		try {
			for (const file of chosen.slice(0, free)) {
				const result = await onAdd(await shrinkPicture(file));
				if (!result.ok) {
					toasts.show(result.message, 'danger');
					return;
				}
			}
		} catch (error) {
			toasts.show(error instanceof Error ? error.message : 'Could not add the picture.', 'danger');
		} finally {
			adding = false;
		}
	}
</script>

{#if free > 0}
	<button
		type="button"
		class:compact
		aria-label={adding ? 'Adding picture' : 'Add picture'}
		aria-busy={adding}
		disabled={!online || adding}
		aria-describedby={online ? undefined : hintId}
		onclick={() => input?.click()}
	>
		<Icon name="image" />
		{#if !compact}{adding ? 'Adding…' : 'Picture'}{/if}
	</button>
	<input
		bind:this={input}
		type="file"
		accept="image/*"
		multiple
		hidden
		aria-label="Choose pictures"
		onchange={add}
	/>
{/if}

<style>
	button {
		flex: 1 0 auto;
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 0.4rem;
		min-height: var(--touch);
		padding: 0 0.4rem;
		border: 1px solid var(--border);
		border-radius: var(--radius);
		color: var(--primary);
	}

	.compact {
		padding: 0;
	}
</style>

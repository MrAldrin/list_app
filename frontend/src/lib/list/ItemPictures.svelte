<!--
	The pictures of an item, in the item editor below the notes: up to 4 small
	pictures (tap to enlarge), "Add picture", and the links in the notes with
	the picture of each linked page. Everything here changes at once, not on Save.
-->
<script module lang="ts">
	export interface Picture {
		uid: string;
		src: string;
	}
	export interface LinkPicture {
		href: string;
		/** Null until the server has the note with this link. */
		src: string | null;
	}
</script>

<script lang="ts">
	import { linkSite } from '#lib/note-links.ts';
	import { MAX_ITEM_PICTURES } from '#lib/picture-limits.ts';
	import Icon from '#lib/ui/Icon.svelte';
	import NeedsConnection from '#lib/ui/NeedsConnection.svelte';
	import { toasts } from '#lib/ui/toasts.svelte.ts';
	import { shrinkPicture } from './shrink-picture.ts';

	let {
		pictures,
		links,
		online,
		onAdd,
		onView
	}: {
		pictures: readonly Picture[];
		links: readonly LinkPicture[];
		online: boolean;
		onAdd: (picture: Blob) => Promise<{ ok: true } | { ok: false; message: string }>;
		onView: (picture: Picture) => void;
	} = $props();

	const hintId = $props.id();
	let input = $state<HTMLInputElement>();
	let adding = $state(false);
	/** Links whose page gave no picture; they stay plain links. */
	let plain = $state.raw<ReadonlySet<string>>(new Set());
	const free = $derived(MAX_ITEM_PICTURES - pictures.length);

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

{#if pictures.length > 0}
	<ul class="pictures" aria-label="Pictures">
		{#each pictures as picture, index (picture.uid)}
			<li>
				<button type="button" onclick={() => onView(picture)}>
					<img src={picture.src} alt="Picture {index + 1}" />
				</button>
			</li>
		{/each}
	</ul>
{/if}
{#if free > 0}
	<button
		class="add"
		type="button"
		disabled={!online || adding}
		aria-describedby={online ? undefined : hintId}
		onclick={() => input?.click()}
	>
		<Icon name="image" />
		{adding ? 'Adding…' : 'Add picture'}
	</button>
	<NeedsConnection id={hintId} show={!online} />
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
{#if links.length > 0}
	<ul class="links" aria-label="Links in notes">
		{#each links as link (link.href)}
			<li>
				<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- another website -->
				<a href={link.href} target="_blank" rel="noopener noreferrer">
					{#if link.src && !plain.has(link.href)}
						<img src={link.src} alt="" onerror={() => (plain = new Set([...plain, link.href]))} />
					{/if}
					<span>{linkSite(link.href)}</span>
				</a>
			</li>
		{/each}
	</ul>
{/if}

<style>
	ul {
		list-style: none;
		margin: 0;
		padding: 0;
	}

	.pictures {
		display: grid;
		grid-template-columns: repeat(4, 1fr);
		gap: 0.5rem;
	}

	.pictures button {
		display: block;
		width: 100%;
		min-width: 0;
		padding: 0;
		aspect-ratio: 1;
		overflow: hidden;
		border: 1px solid var(--border);
		border-radius: var(--radius);
	}

	img {
		display: block;
		object-fit: cover;
	}

	.pictures img {
		width: 100%;
		height: 100%;
		/* The text shown while a picture cannot load. */
		font-size: 0.75rem;
	}

	.add {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 0.5rem;
		min-height: var(--touch);
		border: 1px solid var(--border);
		border-radius: var(--radius);
		color: var(--primary);
	}

	.links {
		display: grid;
		gap: 0.5rem;
	}

	.links a {
		display: flex;
		align-items: center;
		gap: 0.75rem;
		min-height: var(--touch);
		color: var(--primary);
		overflow-wrap: anywhere;
	}

	.links img {
		width: 5rem;
		height: 5rem;
		flex-shrink: 0;
		border: 1px solid var(--border);
		border-radius: var(--radius);
	}
</style>

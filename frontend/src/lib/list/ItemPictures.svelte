<!--
	The pictures of an item, in the notes box of the item editor: first the
	links in the notes, each with the picture of its page (a tap opens the
	page), then the item's own pictures (a tap enlarges one).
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

	let {
		pictures,
		links,
		onView
	}: {
		pictures: readonly Picture[];
		links: readonly LinkPicture[];
		onView: (picture: Picture) => void;
	} = $props();

	/** Links whose page gave no picture; they show only the site's name. */
	let plain = $state.raw<ReadonlySet<string>>(new Set());
</script>

{#if links.length > 0 || pictures.length > 0}
	<div class="strip">
		{#if links.length > 0}
			<ul role="list" aria-label="Links in notes">
				{#each links as link (link.href)}
					<li>
						<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- another website -->
						<a href={link.href} target="_blank" rel="noopener noreferrer">
							{#if link.src && !plain.has(link.href)}
								<img
									src={link.src}
									alt=""
									onerror={() => (plain = new Set([...plain, link.href]))}
								/>
							{/if}
							<span>{linkSite(link.href)}</span>
						</a>
					</li>
				{/each}
			</ul>
		{/if}
		{#if pictures.length > 0}
			<ul role="list" aria-label="Pictures">
				{#each pictures as picture, index (picture.uid)}
					<li>
						<button type="button" onclick={() => onView(picture)}>
							<img src={picture.src} alt="Picture {index + 1}" />
						</button>
					</li>
				{/each}
			</ul>
		{/if}
	</div>
{/if}

<style>
	.strip {
		display: grid;
		grid-template-columns: repeat(4, minmax(0, 1fr));
		gap: 0.4rem;
		padding: 0 0.5rem 0.5rem;
	}

	/* Both lists share one grid, so the pictures continue after the links. */
	ul {
		display: contents;
		list-style: none;
	}

	a,
	button {
		position: relative;
		display: grid;
		place-items: center;
		width: 100%;
		min-width: 0;
		padding: 0;
		aspect-ratio: 1;
		overflow: hidden;
		border: 1px solid var(--border);
		border-radius: var(--radius);
		color: var(--primary);
	}

	img {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		object-fit: cover;
		/* The text shown while a picture cannot load. */
		font-size: 0.75rem;
	}

	span {
		max-width: 100%;
		padding: 0.1rem 0.25rem;
		font-size: 0.75rem;
		text-align: center;
		overflow-wrap: anywhere;
	}

	/* On a picture, the name of the site is a caption at the bottom. */
	img + span {
		position: absolute;
		inset: auto 0 0;
		background: rgb(0 0 0 / 0.65);
		color: #ffffff;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
</style>

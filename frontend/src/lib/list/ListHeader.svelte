<!--
	The top bar of the list page: a back link to the room (the app name on a
	share link, as NiceGUI), the list name (cut off with "…" when long) and the
	list menu. The due bell and Options live in the bottom bar. The bar stays at the top of the screen while the page scrolls.
-->
<script lang="ts">
	import type { Snippet } from 'svelte';
	import Brand from '#lib/ui/Brand.svelte';
	import HubLink from '#lib/ui/HubLink.svelte';
	import BackLink from '#lib/ui/BackLink.svelte';

	let {
		name,
		roomHref,
		menu
	}: {
		name: string;
		/** Null on a share link: it gives no way into the room. */
		roomHref: string | null;
		menu?: Snippet;
	} = $props();
</script>

<header class="bar list-top-bar">
	<div class="inner">
		{#if roomHref}
			<BackLink href={roomHref} label="Back to room" icon />
		{:else}
			<Brand />
		{/if}
		<h1 title={name}>{name}</h1>
		<div class="end">
			<HubLink />
			{@render menu?.()}
		</div>
	</div>
</header>

<style>
	/* Stay outside the scrolling content, like the bottom bar. The layout
	   reserves space below this bar for notices and list rows. */
	.bar {
		position: fixed;
		top: var(--keyboard-top, 0px);
		inset-inline: 0;
		z-index: 10;
		padding: env(safe-area-inset-top) calc(1rem + env(safe-area-inset-right)) 0
			calc(1rem + env(safe-area-inset-left));
		background: var(--bg);
	}

	.inner {
		max-width: 30rem;
		height: var(--touch);
		margin-inline: auto;
		display: flex;
		align-items: center;
		gap: 0.25rem;
	}

	.end {
		flex-shrink: 0;
		display: flex;
		align-items: center;
		gap: 0.25rem;
	}

	h1 {
		flex: 1;
		min-width: 0;
		margin: 0;
		font-size: 1.25rem;
		/* Long names end with "…" instead of taking more lines. */
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
</style>

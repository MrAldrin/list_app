<!--
	A bar fixed to the bottom of the screen, within thumb reach on a phone. The
	list page puts "Add or Search" here; the room page puts "Add New List" here.
	An empty spacer of the same height stays in the page, so the last rows can
	scroll out from under the bar. The bar rises above the phone keyboard, but
	stays in place during overscroll. While the keyboard is open, the bar drops
	its bottom gap: the keyboard already covers the home bar. While a bar is
	shown, the page scrolls inside the layout's screen box, which follows the
	part of the screen the keyboard leaves visible (see +layout.svelte). Toasts use the bar's measured height to
	stay above it.
-->
<script lang="ts">
	import type { Snippet } from 'svelte';

	let { children }: { children: Snippet } = $props();

	/** The full bar height, including its border and safe-area padding. */
	let height = $state(0);
	let bar = $state<HTMLDivElement>();

	$effect(() => {
		const element = bar;
		if (!element) return;
		const measure = () => (height = element.offsetHeight);
		measure();
		let frame = 0;
		const observer = new ResizeObserver(() => {
			// The bar height resizes the toast fit area. Do not resize it while
			// WebKit is delivering notifications for the same layout pass.
			cancelAnimationFrame(frame);
			frame = requestAnimationFrame(measure);
		});
		observer.observe(element, { box: 'border-box' });
		return () => {
			observer.disconnect();
			cancelAnimationFrame(frame);
		};
	});

	$effect(() => {
		const { style } = document.documentElement;
		style.setProperty('--bottom-bar', `${height}px`);
		return () => style.removeProperty('--bottom-bar');
	});

	// The page scrolls in the layout's screen box while a bar is shown.
	$effect(() => {
		const root = document.documentElement;
		root.toggleAttribute('data-bottom-bar', true);
		return () => root.removeAttribute('data-bottom-bar');
	});
</script>

<div class="spacer" style:height="{height}px" aria-hidden="true"></div>
<div class="bottom-bar" bind:this={bar}>
	<div class="inner">
		{@render children()}
	</div>
</div>

<style>
	.bottom-bar {
		position: fixed;
		left: 0;
		right: 0;
		bottom: var(--keyboard, 0px);
		/* Above the items; below the connection pill (20) and dialogs. */
		z-index: 10;
		background: var(--bg);
		border-top: 1px solid var(--border);
		/* Keep the controls clear of the home bar and rounded corners. */
		padding: 0 calc(1rem + env(safe-area-inset-right)) max(0.75rem, env(safe-area-inset-bottom))
			calc(1rem + env(safe-area-inset-left));
	}

	/* The open keyboard covers the home bar: no gap below the field then. */
	:global(:root[data-keyboard]) .bottom-bar {
		padding-bottom: 0;
	}

	/* The same width as the page column (`.page` in app.css). */
	.inner {
		position: relative;
		max-width: 32rem;
		margin: 0 auto;
	}
</style>

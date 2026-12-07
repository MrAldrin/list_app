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

	The bar has two looks. While none of its text fields has focus, it is
	"compact": no full-width strip, only its controls floating over the list
	just above the home bar, with a short fade behind them. Controls style
	their compact look with `:global(.compact)`. Round ends keep them clear of
	the rounded screen corners. While a field has focus, the bar is the full
	strip on top of the keyboard. A tap outside the bar then only closes the
	keyboard (see tap-away.ts).
-->
<script lang="ts">
	import type { Snippet } from 'svelte';
	import { closeKeyboardOnTapOutside, isTextField } from './tap-away.ts';

	let { children }: { children: Snippet } = $props();

	/** The full bar height, including its border and safe-area padding. */
	let height = $state(0);
	let bar = $state<HTMLDivElement>();
	/** A text field in the bar has focus: show the full strip. */
	let typing = $state(false);

	$effect(() => {
		if (bar) return closeKeyboardOnTapOutside(bar);
	});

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
<div
	class="bottom-bar"
	class:compact={!typing}
	bind:this={bar}
	onfocusin={(event) => (typing = isTextField(event.target))}
	onfocusout={(event) =>
		(typing = isTextField(event.relatedTarget) && !!bar?.contains(event.relatedTarget))}
>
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
	:global(:root[data-keyboard]) .bottom-bar:not(.compact) {
		padding-bottom: 0;
	}

	/* No strip: the list shows behind the controls. They sit 1rem lower than
	   the home-bar inset (just above the home bar), and at least 0.75rem
	   above the edge on phones without an inset. The top padding is a short
	   fade, so the text of a row behind the controls stays readable. Taps
	   pass through the fade to the row. */
	.bottom-bar.compact {
		padding-top: 1rem;
		padding-bottom: max(0.75rem, env(safe-area-inset-bottom) - 1rem);
		border-top-color: transparent;
		background: linear-gradient(to bottom, transparent, var(--bg) 1rem);
		pointer-events: none;
	}

	.compact .inner {
		pointer-events: auto;
	}

	/* The same width as the page column (`.page` in app.css). */
	.inner {
		position: relative;
		max-width: 32rem;
		margin: 0 auto;
	}
</style>

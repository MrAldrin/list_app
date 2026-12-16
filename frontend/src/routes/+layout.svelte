<script lang="ts">
	import { onMount } from 'svelte';
	import HubLink from '#lib/ui/HubLink.svelte';
	import { resolve } from '$app/paths';
	import { onNavigate } from '$app/navigation';
	import { page } from '$app/state';
	import { manifestHref } from '#lib/install/manifest.ts';
	import { registerServiceWorker } from '#lib/service-worker.ts';
	import { endStaleBuildReload } from '#lib/stale-build.ts';
	import AppearanceDialog from '#lib/ui/AppearanceDialog.svelte';
	import ThemeToggle from '#lib/ui/ThemeToggle.svelte';
	import { startTheme, theme } from '#lib/ui/theme.svelte.ts';
	import { watchKeyboard } from '#lib/ui/keyboard.ts';
	import Toast from '#lib/ui/Toast.svelte';
	import UpdateNotice from '#lib/ui/UpdateNotice.svelte';
	// Importing a CSS file here adds it to every page.
	import '../app.css';

	let { children } = $props();
	let screen = $state<HTMLDivElement>();

	// The screen box stays between pages, so its scroll position would carry
	// over to the next page. Start a new page at the top, as the browser does
	// for the document. A reveal link to the same page keeps its own scroll.
	onNavigate(({ from, to }) => {
		if (screen && from?.url.pathname !== to?.url.pathname) screen.scrollTop = 0;
	});

	// One manifest link for the whole app, changed when the page changes: the
	// room page's icon opens that room, any other page's the start page.
	// `resolve('/')` is the app's base path with a slash: `/`.
	const base = resolve('/').replace(/\/$/, '');
	const manifest = $derived(manifestHref(page.route.id, page.params, base));

	// Light or dark mode for every page; it follows the system while no
	// choice is saved. The returned function stops that when the app closes.
	$effect(() => startTheme());

	// The bottom bar, the screen of bar pages and toasts move together when the
	// phone keyboard opens.
	$effect(() => {
		const root = document.documentElement;
		const { style } = root;
		const stop = watchKeyboard(({ open, inset, top }) => {
			style.setProperty('--keyboard', `${inset}px`);
			style.setProperty('--keyboard-top', `${top}px`);
			// The keyboard covers the home bar, so the bottom bar drops its safe-area gap.
			root.toggleAttribute('data-keyboard', open);
			const viewport = window.visualViewport;
			if (open && viewport) {
				style.setProperty('--keyboard-view-height', `${viewport.height}px`);
			} else {
				style.removeProperty('--keyboard-view-height');
			}
		});
		return () => {
			stop?.();
			root.removeAttribute('data-keyboard');
			style.removeProperty('--keyboard');
			style.removeProperty('--keyboard-top');
			style.removeProperty('--keyboard-view-height');
		};
	});

	onMount(() => {
		// The first page loaded; a failed lazy import after this is SvelteKit's to handle.
		endStaleBuildReload();
		void registerServiceWorker();
	});
</script>

<svelte:head>
	<link rel="manifest" href={manifest} />
</svelte:head>

{#if theme.appearanceOpen}
	<AppearanceDialog onClose={() => (theme.appearanceOpen = false)} />
{/if}
<!-- The top edge of the screen (see the style below). It stays in the
     layout, so it is the same element on every page. -->
<div class="top-edge" aria-hidden="true"></div>
<!-- On pages with a bottom bar, this is the screen that scrolls (see below). -->
<div class="screen" bind:this={screen}>
	<div class="hub-strip">
		{#if page.route.id !== '/'}
			<a href={resolve('/')}>← Back</a>
		{/if}
		<HubLink />
	</div>
	<!-- NiceGUI has its dark mode button on every page. Pages with a top bar
	     show it there; the others get it here, above the page. -->
	{#if theme.headerToggles === 0}
		<div class="theme-corner"><ThemeToggle corner /></div>
	{/if}
	<UpdateNotice />
	{@render children()}
</div>
<!-- In the layout, so toasts stay visible while moving between pages. -->
<Toast />

<style>
	.hub-strip {
		display: flex;
		position: sticky;
		top: 0;
		z-index: 5;
		background: var(--bg);
		align-items: center;
		max-width: 32rem;
		margin: auto;
		padding: 0 1rem;
	}
	.hub-strip a {
		color: inherit;
		font-weight: 600;
	}
	.screen:has(:global(.list-top-bar)) .hub-strip {
		display: none;
	}

	/* Pages with a bottom bar scroll inside this box, not the whole document.
	   The box always covers the part of the screen that the phone keyboard
	   leaves visible. iOS moves the visible area down when a field gets focus;
	   the box moves with it, so the page header and the top of the list stay
	   in view above the keyboard. Other pages scroll the document as usual. */
	:global(:root[data-bottom-bar]) .screen {
		position: fixed;
		top: var(--keyboard-top, 0px);
		right: 0;
		bottom: var(--keyboard, 0px);
		left: 0;
		overflow-y: auto;
		/* Overscroll bounces inside the box and does not move the document. */
		overscroll-behavior-y: contain;
		/* The body's cutout padding does not apply to a fixed box. */
		padding: env(safe-area-inset-top) env(safe-area-inset-right) 0 env(safe-area-inset-left);
	}

	/* The document itself never bounces: iOS 26 blurs the top of the screen
	   (status bar and top bar) once the page scrolls, even a little. */
	:global(:root[data-bottom-bar]),
	:global(:root[data-bottom-bar] body) {
		overscroll-behavior: none;
	}

	/* The fixed list bar sits above both page notices and list rows. Keep
	   scrolled targets, such as Options, clear of the bar as well. The box
	   itself must start at the top: iOS clips the bar, which is inside the
	   box, to the box's area. */
	:global(:root[data-bottom-bar]) .screen:has(:global(.list-top-bar)) {
		padding-top: calc(var(--touch) + env(safe-area-inset-top));
		scroll-padding-top: calc(var(--touch) + env(safe-area-inset-top));
	}

	/* iOS 26 blurs the top of the screen unless a solid, full-width, fixed
	   element covers the top edge. In the home-screen app iOS looks for it
	   only until the first tap, then keeps the element it found. Page headers
	   come and go between pages, so this strip stays in the layout. It has
	   the page colour, so it does not show. iOS needs it taller than 10px. */
	.top-edge {
		position: fixed;
		top: 0;
		inset-inline: 0;
		z-index: 11;
		height: 11px;
		background: var(--bg);
		pointer-events: none;
	}

	/* Lined up with the right edge of the page column (`.page` in app.css). */
	.theme-corner {
		display: flex;
		justify-content: flex-end;
		max-width: 32rem;
		margin: 0 auto;
		padding: 0.5rem 1rem 0;
	}
</style>

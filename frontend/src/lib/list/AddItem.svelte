<!--
	The "Add or Search" field. Enter (or the Add button) adds the typed text,
	unless an arrow key highlights a suggestion; Enter then adds or restores the
	highlighted name. Clicking or tapping a suggestion also selects it. Escape
	closes the list. Leaving the field hides the list (the text stays); coming
	back shows it again. The field keeps focus after selecting a suggestion, so
	the next item can be typed at once. Suggestions open above the bottom bar.
	While blank, the same list offers usual items only on focus.

	The form is one pill with round ends, the same with or without focus: a
	search icon, the field and a round + button. A press on + with a blank field
	opens the field instead.
-->
<script lang="ts">
	import { SvelteMap } from 'svelte/reactivity';
	import { MAX_NAME_LENGTH } from '#lib/ui/field-limits.ts';
	import type { Item } from '#lib/data/index.ts';
	import { itemSuggestions, usualItemSuggestions } from './items';
	import { trimText } from '#lib/trim-text.ts';
	import { keepFocus } from '#lib/ui/focus.ts';
	import Icon from '#lib/ui/Icon.svelte';

	let {
		items,
		canEdit,
		text = $bindable(''),
		onAdd
	}: {
		/** All items of the list, hidden ones included. */
		items: readonly Item[];
		/** Whether edits may start (offline they are queued). */
		canEdit: boolean;
		/** The field text also drives local search. */
		text?: string;
		/** Adds the (normalized) name; true when the field should be cleared. */
		onAdd: (name: string) => Promise<boolean>;
	} = $props();
	let input = $state<HTMLInputElement>();
	let popup = $state<HTMLUListElement>();
	let popupHeight = $state(0);
	const suggestions = $derived(itemSuggestions(items, text));
	const usual = $derived(usualItemSuggestions(items, text));
	const addCounts = $derived.by(() => {
		const counts = new SvelteMap<string, number>();
		for (const item of items)
			counts.set(item.name, Math.max(counts.get(item.name) ?? 0, item.add_count));
		return counts;
	});
	/** The highlighted suggestion, tracked by name so live sorting cannot change it. */
	let activeName = $state<string | null>(null);
	/** Escape hides the suggestions until the text changes. */
	let closed = $state(false);
	/** Suggestions show only while the field has focus. */
	let focused = $state(false);
	// Blank text: offer usual items in the same popup (empty when typing).
	const usualMode = $derived(usual.length > 0);
	const shown = $derived(closed || !focused ? [] : usualMode ? usual : suggestions);
	const expanded = $derived(shown.length > 0 && popupHeight > 0);
	const active = $derived(!expanded || activeName === null ? -1 : shown.indexOf(activeName));
	// Unique ids on the page, for the ARIA links between field and suggestions.
	const listId = $props.id();

	// Toasts need the height only while the popup is open.
	$effect(() => {
		if (!popup || !popupHeight) return;
		const { style } = document.documentElement;
		const gap = getComputedStyle(popup).marginBottom;
		style.setProperty('--bottom-popup', `calc(${popupHeight}px + ${gap})`);
		return () => style.removeProperty('--bottom-popup');
	});

	// Arrow keys can highlight an option below the visible three; scroll it into view.
	$effect(() => {
		if (active >= 0)
			document.getElementById(`${listId}-${active}`)?.scrollIntoView({ block: 'nearest' });
	});

	// A live update can remove the highlighted suggestion; do not revive it later.
	$effect(() => {
		if (activeName !== null && (!expanded || !shown.includes(activeName))) activeName = null;
	});

	function blurred() {
		focused = false;
		activeName = null;
	}

	// A tap sends mousedown after touchend. Focus before the browser can
	// pan the page to reveal the field: the bottom bar already lifts it.
	// Leave caret placement and text selection to the browser.
	function focusWithoutPan(event: MouseEvent) {
		if (event.button !== 0 || !input || input.value || document.activeElement === input) return;
		event.preventDefault();
		input.focus({ preventScroll: true });
	}

	function typed() {
		activeName = null;
		closed = false;
	}

	// Arrow keys move the highlight and wrap around at either end.
	function keydown(event: KeyboardEvent) {
		const count = expanded ? shown.length : 0;
		if (event.key === 'ArrowDown' && count > 0) {
			event.preventDefault();
			activeName = shown[(active + 1) % count];
		} else if (event.key === 'ArrowUp' && count > 0) {
			event.preventDefault();
			activeName = shown[active <= 0 ? count - 1 : active - 1];
		} else if (event.key === 'Escape' && count > 0) {
			event.preventDefault();
			closed = true;
			activeName = null;
		}
	}

	async function add(raw: string) {
		const name = trimText(raw);
		if (!name) {
			input?.focus({ preventScroll: true });
			return;
		}
		if (!canEdit) {
			text = name;
			return;
		}
		const sent = text;
		activeName = null;
		input?.focus({ preventScroll: true });
		const clear = await onAdd(name);
		// Clear only if nothing new was typed while waiting for the server.
		if (clear && text === sent) text = '';
	}

	function submit(event: SubmitEvent) {
		event.preventDefault();
		void add(active >= 0 && shown[active] ? shown[active] : text);
	}
</script>

<div class="add">
	<form onsubmit={submit} novalidate>
		<span class="search-icon"><Icon name="search" /></span>
		<input
			bind:this={input}
			bind:value={text}
			maxlength={MAX_NAME_LENGTH}
			onmousedown={focusWithoutPan}
			oninput={typed}
			onkeydown={keydown}
			onfocus={() => (focused = true)}
			onblur={blurred}
			role="combobox"
			aria-autocomplete="list"
			aria-expanded={expanded}
			aria-controls={expanded ? listId : undefined}
			aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined}
			aria-label="Add or Search"
			placeholder="Add or Search"
			autocomplete="off"
			autocapitalize="none"
			enterkeyhint="enter"
		/>
		<button
			class="primary"
			type="submit"
			disabled={!canEdit}
			onpointerdown={keepFocus}
			onmousedown={keepFocus}
		>
			<span class="plus"><Icon name="add" /></span>
			<span class="label">Add</span>
		</button>
	</form>

	{#if shown.length > 0}
		<!-- A combobox's popup: screen readers announce the highlighted option
		     while the focus stays in the field. -->
		<ul
			id={listId}
			class="suggestions"
			bind:this={popup}
			bind:offsetHeight={popupHeight}
			style:visibility={expanded ? undefined : 'hidden'}
			role="listbox"
			aria-label={usualMode ? 'Usual items' : 'Suggestions'}
		>
			{#if usualMode}
				<li class="heading" role="presentation" aria-hidden="true">Usual items</li>
			{/if}
			{#each shown as name, index (name)}
				<!-- Keyboard handling stays on the combobox; options are not tab stops. -->
				<!-- Prevent touch mousedown from unmounting an option before its click. -->
				<!-- svelte-ignore a11y_click_events_have_key_events -->
				<li
					id="{listId}-{index}"
					class:active={index === active}
					role="option"
					aria-selected={index === active}
					onmousedown={keepFocus}
					onclick={() => add(name)}
				>
					<span>{name}</span>
					<span class="count" aria-label={`Added ${addCounts.get(name) ?? 0} times`}
						>{addCounts.get(name) ?? 0}×</span
					>
				</li>
			{/each}
		</ul>
	{/if}
</div>

<style>
	/* The list page's bottom bar holds this field. The suggestions float
	   above it, over the items, so the list does not jump while typing. */
	.add {
		position: relative;
	}

	/* One pill with round ends. The bottom bar only changes its width. */
	form {
		display: flex;
		align-items: center;
		gap: 0.25rem;
		padding: 0 0 0 0.75rem;
		border: 1px solid var(--control-border);
		border-radius: calc(var(--touch) / 2);
		container-type: inline-size;
		background: var(--surface);
		box-shadow: var(--shadow);
	}

	.search-icon {
		display: block;
		color: var(--text-muted);
	}

	input {
		flex: 1;
		min-width: 0;
		padding-left: 0.25rem;
		border: 0;
		background: transparent;
	}

	/* With large text the hint would be cut off: it stays small and the
	   search icon gives up its place. */
	input::placeholder {
		font-size: min(1em, 16px);
	}

	@container (max-width: 12rem) {
		.search-icon {
			display: none;
		}

		input {
			padding-inline: 0;
		}
	}

	/* No focus ring: the caret and the open suggestions show focus. */
	input:focus-visible {
		outline: none;
	}

	/* A round + inside the pill. The button keeps the full touch size; only
	   the circle inside it is drawn. */
	form button {
		display: grid;
		place-items: center;
		padding: 0;
		border-radius: 50%;
		background: transparent;
	}

	.plus {
		display: grid;
		place-items: center;
		/* An even gap to the pill's edge. Sized from the pill, not in rem: the
		   circle must not outgrow the pill when the phone uses larger text. */
		width: calc(var(--touch) - 8px);
		height: calc(var(--touch) - 8px);
		border-radius: 50%;
		background: var(--primary);
		color: var(--primary-text);
	}

	.label {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
	}

	ul {
		--popup-gap: 0.25rem;
		/* A one-line option. Options as tall as their text keep the popup
		   short; a long name that wraps makes only its own row taller. */
		--option-pad: 0.375rem;
		--option-height: calc(1lh + 2 * var(--option-pad));
		position: absolute;
		bottom: 100%;
		left: 0;
		right: 0;
		z-index: 5;
		list-style: none;
		margin: 0 0 var(--popup-gap);
		padding: 0;
		background: var(--surface);
		border-radius: var(--radius);
		box-shadow: var(--shadow);
	}

	/* Put the padding inside the scroll area so the popup can shrink to zero. */
	ul::before,
	ul::after {
		content: '';
		display: block;
		height: 0.125rem;
	}

	ul.suggestions {
		/* Scroll instead of pushing toasts out of the visible screen. */
		max-height: min(
			calc(3.5 * var(--option-height) + 0.25rem),
			calc(
				var(--keyboard-view-height, 100dvh) - var(--bottom-bar, 0px) - var(--toast-stack, 0px) -
					var(--toast-gap) - var(--popup-gap) - env(safe-area-inset-top)
			)
		);
		overflow-y: auto;
		overscroll-behavior: contain;
	}

	li {
		display: flex;
		align-items: center;
		width: 100%;
		padding: var(--option-pad) 1rem;
		text-align: left;
		overflow-wrap: anywhere;
		cursor: pointer;
	}

	li .count {
		margin-left: auto;
		padding-left: 1rem;
		white-space: nowrap;
		color: var(--text-muted);
	}

	li.active {
		background: var(--border);
	}

	/* A short label row above the options. */
	li.heading {
		padding-block: 0.25rem;
		color: var(--text-muted);
		font-size: 0.8125rem;
		cursor: default;
	}
</style>

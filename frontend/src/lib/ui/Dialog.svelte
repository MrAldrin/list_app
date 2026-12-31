<!--
	A modal dialog, built on the browser's own <dialog> element. The browser
	then handles the dark backdrop and keeps keyboard focus inside the dialog.
	Escape or a click on the backdrop closes it, as NiceGUI.

	Show it with {#if …}<Dialog …>…</Dialog>{/if}: it opens when it appears, and
	calls `onClose` when the user closes it (Escape or a click outside). The parent then hides it.
-->
<script lang="ts">
	import { untrack, type Snippet } from 'svelte';
	import Toast from './Toast.svelte';
	import { toasts } from './toasts.svelte.ts';

	let {
		title,
		aside,
		onClose,
		focusBox = false,
		roomy = false,
		wide = false,
		children
	}: {
		title: string;
		/** A short muted remark beside the title. */
		aside?: string;
		onClose: () => void;
		/** Focus the dialog, not its first field, so a phone keyboard stays closed. */
		focusBox?: boolean;
		/** Give a long form more of the visible screen, including while typing. */
		roomy?: boolean;
		/** Use the width of a large screen, for a picture. */
		wide?: boolean;
		children: Snippet;
	} = $props();

	// `$props.id()` gives an id that is unique on the page.
	const titleId = $props.id();
	let dialog = $state<HTMLDialogElement>();
	// While this dialog is open it shows the toasts (see `Toast.svelte`). The
	// id is set once the dialog is open, so the toasts are never shown in a
	// dialog that is not on screen yet.
	let toastId = $state<number>();

	$effect(() => {
		if (!dialog) return;
		const box = dialog;
		// The button that opened the dialog, to give the focus back afterwards.
		const opener = document.activeElement;
		// `showModal()` (not `show()`) makes the rest of the page inert.
		box.showModal();
		if (focusBox) box.focus();
		// `untrack`: the list is read and written here, which must not rerun this effect.
		const id = untrack(() => toasts.openDialog());
		toastId = id;
		return () => {
			untrack(() => toasts.closeDialog(id));
			// Removing a dialog (after Escape or Save, say) can leave focus
			// nowhere, so keyboard and screen reader users would start again
			// at the top.
			const focus = document.activeElement;
			const lost = !focus || focus === document.body || box.contains(focus);
			if (lost && opener instanceof HTMLElement && opener.isConnected) {
				opener.focus({ preventScroll: true });
			}
		};
	});

	function closeOnCancel(event: Event) {
		// Native close queues a later `close` event. Update the parent's state
		// now, or a quick reopen can be lost while it still thinks we're open.
		event.preventDefault();
		onClose();
	}

	// A backdrop click targets the <dialog> itself, but so does a click on its
	// padding; only a point outside the box closes it.
	function closeOnBackdrop(event: MouseEvent) {
		if (!dialog || event.target !== dialog) return;
		const box = dialog.getBoundingClientRect();
		const inside =
			event.clientX >= box.left &&
			event.clientX <= box.right &&
			event.clientY >= box.top &&
			event.clientY <= box.bottom;
		if (!inside) onClose();
	}
</script>

<!-- Escape raises `cancel`; handle it before the browser queues `close`. -->
<dialog
	bind:this={dialog}
	class:roomy
	class:wide
	aria-labelledby={titleId}
	tabindex={focusBox ? -1 : undefined}
	oncancel={closeOnCancel}
	onclose={onClose}
	onclick={closeOnBackdrop}
>
	<header>
		<h2 id={titleId}>{title}</h2>
		{#if aside}<p>{aside}</p>{/if}
	</header>
	<!-- The dialog's content, passed in by the parent between the tags. -->
	{@render children()}
	{#if toastId !== undefined}
		<Toast dialogId={toastId} />
	{/if}
</dialog>

<style>
	dialog {
		/* A modal is outside the page layout. Center it in the safe area. */
		inset: env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom)
			env(safe-area-inset-left);
		width: min(100% - 2rem - env(safe-area-inset-left) - env(safe-area-inset-right), 24rem);
		max-height: calc(100% - 2em - 6px - env(safe-area-inset-top) - env(safe-area-inset-bottom));
		border: none;
		border-radius: var(--radius);
		padding: 1rem;
		background: var(--surface);
		color: var(--text);
		box-shadow: var(--shadow);
	}

	dialog.roomy {
		inset-block-start: calc(var(--keyboard-top, 0px) + env(safe-area-inset-top));
		inset-block-end: max(var(--keyboard, 0px), env(safe-area-inset-bottom));
		width: calc(100% - 1rem - env(safe-area-inset-left) - env(safe-area-inset-right));
		max-width: 24rem;
		max-height: calc(
			100% - 1rem - var(--keyboard-top, 0px) - env(safe-area-inset-top) -
				max(var(--keyboard, 0px), env(safe-area-inset-bottom))
		);
		/* No bottom padding: the actions row brings its own and sticks to the
		   edge. Browsers measure `sticky` from inside the padding. */
		padding: 0.75rem 0.75rem 0;
		/* Keep a focused field clear of the actions row, which stays in view. */
		scroll-padding-bottom: calc(var(--touch) + 1.25rem);
	}

	dialog.wide {
		width: fit-content;
		max-width: min(100% - 1rem - env(safe-area-inset-left) - env(safe-area-inset-right), 60rem);
		padding: 0.75rem;
	}

	dialog:focus {
		outline: none;
	}

	dialog::backdrop {
		background: rgb(0 0 0 / 0.45);
	}

	header {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		justify-content: space-between;
		gap: 0 0.75rem;
		margin-bottom: 0.75rem;
	}

	header p {
		margin: 0;
		color: var(--text-muted);
		font-size: 0.875rem;
	}

	h2 {
		min-width: 0;
		margin: 0;
		font-size: 1.15rem;
		/* Long list names wrap instead of widening the dialog. */
		overflow-wrap: anywhere;
	}
</style>

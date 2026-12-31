<!--
	A dialog with a form: the fields, then the actions row (Cancel and a submit
	button). While `onSubmit` runs, the submit button is disabled and another
	submit is ignored. `onSubmit` decides the outcome itself (toasts, closing);
	it can throw, and the busy state still ends.
-->
<script lang="ts">
	import type { Snippet } from 'svelte';
	import Dialog from './Dialog.svelte';

	let {
		title,
		aside,
		submitLabel,
		danger = false,
		submitDisabled = false,
		focusBox = false,
		roomy = false,
		onSubmit,
		onClose,
		leading,
		children
	}: {
		title: string;
		/** A short muted remark beside the title. */
		aside?: string;
		submitLabel: string;
		/** A red submit button, for a change that cannot be undone. */
		danger?: boolean;
		/** Blocks submit and disables the button, for example in a read-only room. */
		submitDisabled?: boolean;
		/** Focus the dialog, not its first field (see Dialog). */
		focusBox?: boolean;
		/** Give a long form more room (see Dialog). */
		roomy?: boolean;
		onSubmit: () => Promise<void>;
		onClose: () => void;
		/** Optional buttons at the start of the actions row, such as Delete. */
		leading?: Snippet;
		/** The fields. */
		children: Snippet;
	} = $props();

	let busy = $state(false);

	async function submit(event: SubmitEvent) {
		event.preventDefault();
		if (busy || submitDisabled) return;
		busy = true;
		try {
			await onSubmit();
		} finally {
			busy = false;
		}
	}

	// A tap on a button moves the focus, which closes the phone keyboard and
	// moves the button away before the tap ends. Keep the focus where it is.
	function keepKeyboard(event: MouseEvent) {
		if (document.documentElement.hasAttribute('data-keyboard')) event.preventDefault();
	}
</script>

<Dialog {title} {aside} {onClose} {focusBox} {roomy}>
	<form class:with-leading={leading} onsubmit={submit} novalidate>
		{@render children()}
		<div class="actions">
			{#if leading}{@render leading()}{/if}
			<button type="button" onmousedown={keepKeyboard} onclick={onClose}>Cancel</button>
			<button
				class={danger ? 'danger' : 'primary'}
				type="submit"
				onmousedown={keepKeyboard}
				disabled={busy || submitDisabled}>{submitLabel}</button
			>
		</div>
	</form>
</Dialog>

<style>
	/* With leading buttons (the item editor): a tighter form, and the buttons
	   spread over the row, since the leading spacer pushes them apart. */
	form.with-leading {
		gap: 0.5rem;
	}

	.with-leading .actions {
		align-items: center;
		justify-content: normal;
		/* Save stays in view while a long form scrolls. The row has the bottom
		   padding that the `roomy` dialog leaves out. */
		position: sticky;
		bottom: 0;
		z-index: 1;
		padding-block: 0.5rem 0.75rem;
		background: var(--surface);
	}
</style>

<!--
	"Add ListR to your home screen": the manual install steps from the room
	menu. It only explains; it changes nothing. The steps for this phone show;
	the other phone's steps are folded. The room page's manifest makes a new icon
	open this room (see manifest.ts).
-->
<script lang="ts">
	import Dialog from '#lib/ui/Dialog.svelte';
	import BrowserMenuPicture from './BrowserMenuPicture.svelte';
	import { phoneKind, type PhoneKind } from './phone-kind.ts';

	let { onClose }: { onClose: () => void } = $props();

	const NAMES: Record<PhoneKind, string> = {
		iphone: 'iPhone or iPad (Safari)',
		android: 'Android (Chrome)'
	};
	const mine = phoneKind();
	const other: PhoneKind = mine === 'android' ? 'iphone' : 'android';
</script>

{#snippet steps(phone: PhoneKind)}
	<BrowserMenuPicture {phone} />
	{#if phone === 'android'}
		<ol>
			<li>Tap <b>⋮</b> in <b>Chrome</b>, next to the web address. Not the ⋮ in ListR.</li>
			<li>
				Tap <b>Install and create shortcut</b>. In an older Chrome: <b>Add to Home screen</b>.
			</li>
			<li>Tap <b>Install</b> and follow the steps.</li>
		</ol>
	{:else}
		<ol>
			<li>
				Tap <b>•••</b> in <b>Safari</b>, next to the web address, then <b>Share</b>. No •••? Tap the
				Share button
				<svg class="share" viewBox="0 0 24 24" aria-hidden="true">
					<path d="M12 15V3M8 7l4-4 4 4M8 10H5v11h14V10h-3" />
				</svg> in Safari.
			</li>
			<li>Scroll down and tap <b>Add to Home Screen</b>.</li>
			<li>Tap <b>Add</b>.</li>
		</ol>
	{/if}
{/snippet}

<Dialog title="Add ListR to your home screen" {onClose} focusBox>
	<div class="body">
		<p>You do this in your browser, not in ListR. The icon then opens this room.</p>
		{#if mine}
			{@render steps(mine)}
			<details>
				<summary>{NAMES[other]}</summary>
				{@render steps(other)}
			</details>
		{:else}
			<h3>{NAMES.iphone}</h3>
			{@render steps('iphone')}
			<h3>{NAMES.android}</h3>
			{@render steps('android')}
		{/if}
		<div class="actions">
			<button type="button" onclick={onClose}>Close</button>
		</div>
	</div>
</Dialog>

<style>
	.body {
		display: grid;
		gap: 0.75rem;
		/* Long help on a short phone screen scrolls inside the dialog. */
		max-height: calc(100dvh - 8rem);
		overflow-y: auto;
	}

	p {
		margin: 0;
	}

	h3 {
		font-size: 1rem;
		margin: 0.5rem 0 0;
	}

	ol {
		display: grid;
		gap: 0.5rem;
		margin: 0;
		padding-left: 1.5rem;
	}

	summary {
		align-content: center;
		min-height: var(--touch);
		cursor: pointer;
	}

	details ol {
		margin-top: 0.75rem;
	}

	.share {
		width: 1.25em;
		height: 1.25em;
		vertical-align: -0.25em;
		fill: none;
		stroke: currentColor;
		stroke-width: 2;
		stroke-linecap: round;
		stroke-linejoin: round;
	}
</style>

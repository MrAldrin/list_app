<!--
	The offline notice. On a list it is a small label that floats below the fixed
	top bar, in the same place as the connection status (which hides meanwhile).
	It takes no room there: rows that move when the connection drops make a tap
	hit the wrong item. Pages without that bar show it in the page.
-->
<script lang="ts">
	import { offlineNoticeText, SAVED_VIEW_NOTICE_DELAY, type RoomHandle } from '#lib/data/index.ts';

	let { room }: { room: RoomHandle } = $props();

	/** One line: what is saved, or how many changes wait on this device to be sent. */
	const text = $derived(offlineNoticeText(room.waitingCount));

	// A failed read or a lost live connection means offline now. A saved view
	// that only waits for its first answer gets a moment first (see the delay).
	const shows = $derived(room.store.showsOfflineNotice);
	const known = $derived(room.store.error !== null || room.store.live === 'reconnecting');
	let waited = $state(false);

	$effect(() => {
		if (!shows) {
			waited = false;
			return;
		}
		const timer = setTimeout(() => (waited = true), SAVED_VIEW_NOTICE_DELAY);
		return () => clearTimeout(timer);
	});
</script>

{#if shows && (known || waited)}
	<p class="saved-notice" role="status">{text}</p>
{/if}
{#if room.store.snapshotWarning}
	<p class="storage-notice" role="status">{room.store.snapshotWarning}</p>
{/if}

<style>
	p {
		margin: 0 0 0.75rem;
		padding: 0.45rem 0.75rem;
		border-left: 3px solid var(--warning);
		border-radius: var(--radius);
		background: var(--surface);
		color: var(--text);
		font-size: 0.875rem;
		line-height: 1.3;
	}

	/* One line on a phone; a very long text ends with "…" instead of wrapping. */
	.saved-notice {
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	:global(.screen:has(.list-top-bar)) .saved-notice {
		position: fixed;
		/* The same place as ConnectionStatus.svelte; the reasons are there. */
		top: calc(var(--keyboard-top, 0px) + env(safe-area-inset-top) + var(--touch) + 2px);
		left: 50%;
		transform: translateX(-50%);
		z-index: 20;
		pointer-events: none;
		box-sizing: border-box;
		max-width: calc(100% - 1rem);
		margin: 0;
		padding: 1px 0.6rem;
		border: 1px solid var(--warning);
		border-radius: 999px;
		box-shadow: var(--shadow);
		/* The gap above the first row is small, so larger text stops growing here. */
		font-size: min(0.75rem, 13px);
		line-height: 1.2;
	}

	.storage-notice {
		color: var(--warning);
	}
</style>

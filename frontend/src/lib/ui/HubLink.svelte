<script lang="ts">
	import { onMount } from 'svelte';
	const configured: unknown = import.meta.env.VITE_HOME_HUB_URL;
	const home =
		typeof configured === 'string' && /^https:\/\/[a-z0-9.-]+\/$/i.test(configured)
			? configured
			: null;
	const railway = 'https://hub-production-d2fe.up.railway.app/';
	let href = $state(railway);
	onMount(() => {
		if (!home) return;
		if (document.referrer === home) href = home;
		try {
			if (document.referrer === home || document.referrer === railway)
				sessionStorage.setItem('hub-launch', href === home ? 'home' : 'public');
			else if (sessionStorage.getItem('hub-launch') === 'home') href = home;
		} catch {
			/* Storage can be off in private browsing. */
		}
	});
</script>

<a {href} rel="noreferrer">
	<svg
		width="18"
		height="18"
		viewBox="0 0 24 24"
		fill="none"
		stroke="currentColor"
		stroke-width="1.8"
		aria-hidden="true"><path d="M3 10 12 3l9 7v11h-6v-7H9v7H3Z" /></svg
	>Hub
</a>

<style>
	a {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		min-height: var(--touch);
		margin-left: auto;
		color: inherit;
		font-size: 0.875rem;
		font-weight: 600;
		text-decoration: none;
	}
	a:hover,
	a:focus-visible {
		text-decoration: underline;
	}
</style>

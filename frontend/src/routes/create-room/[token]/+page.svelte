<!--
	An invitation link (/create-room/{token}).
	Anyone with it can create a room while it is active (docs/room-invitations.md).
	A link that cannot create a room shows a message and no form.
	The header has the app name and the theme button, as in the other pages.
-->
<script lang="ts">
	import { page } from '$app/state';
	import { invitation } from '#lib/data/index.ts';
	import CreateRoomForm from '#lib/invitation/CreateRoomForm.svelte';
	import Brand from '#lib/ui/Brand.svelte';
	import LoadError from '#lib/ui/LoadError.svelte';
	import ThemeToggle from '#lib/ui/ThemeToggle.svelte';

	const token = $derived(page.params.token ?? '');

	let status = $state<'checking' | 'active' | 'unavailable' | 'error'>('checking');
	let error = $state('');

	async function check(link: string) {
		status = 'checking';
		try {
			status = (await invitation.active(link)) ? 'active' : 'unavailable';
		} catch (caught) {
			error = caught instanceof Error ? caught.message : 'Something went wrong.';
			status = 'error';
		}
	}

	$effect(() => {
		void check(token);
	});
</script>

<svelte:head>
	<title>Create your room – ListR</title>
</svelte:head>

<main class="page">
	<header>
		<Brand />
		<ThemeToggle />
	</header>
	{#if status === 'checking'}
		<p class="muted">Loading…</p>
	{:else if status === 'error'}
		<LoadError
			title="Could not check this invitation."
			detail={error}
			onRetry={() => check(token)}
		/>
	{:else if status === 'unavailable'}
		<div class="card">
			<h1>Create your room</h1>
			<p>This invitation is invalid or no longer active.</p>
			<p>Ask the app admin for a new invitation.</p>
		</div>
	{:else}
		<CreateRoomForm {token} />
	{/if}
</main>

<style>
	header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		margin-bottom: 1rem;
	}

	.card {
		display: grid;
		gap: var(--gap);
	}
</style>

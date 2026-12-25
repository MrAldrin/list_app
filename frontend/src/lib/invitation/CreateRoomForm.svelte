<!--
	"Create your room" from an invitation link: a room name and a password.
	The password is readable while typing, so there is no second field to
	confirm it. The server checks the invitation again when the room is
	created. The form then signs in with the same password and opens the room.
	If that sign-in fails, the room page asks for the password.
-->
<script lang="ts">
	import {
		MAX_NAME_LENGTH,
		MIN_PASSWORD_LENGTH,
		shortPasswordMessage
	} from '#lib/ui/field-limits.ts';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { invitation, login } from '#lib/data/index.ts';

	let { token }: { token: string } = $props();

	let name = $state('');
	let password = $state('');
	let error = $state('');
	let busy = $state(false);
	// Once created, or when the link stopped working, the button stays disabled.
	let done = $state(false);

	async function submit(event: SubmitEvent) {
		event.preventDefault();
		if (busy || done) return;
		error = shortPasswordMessage(password) ?? '';
		if (error) return;
		busy = true;
		const sent = password;
		const created = await invitation.createRoom(token, name, sent);
		if (!created.ok) {
			busy = false;
			done = invitation.isUnavailableResult(created);
			error = created.message;
			return;
		}
		done = true;
		const { slug } = created.result;
		await login(slug, sent);
		password = '';
		await goto(resolve('/room/[slug]', { slug }));
	}
</script>

<form class="card" onsubmit={submit} novalidate>
	<h1>Create your room</h1>
	<p class="muted">A room holds your shared lists.</p>
	<label for="new-room-name">Room name</label>
	<input id="new-room-name" bind:value={name} maxlength={MAX_NAME_LENGTH} autocomplete="off" />
	<label for="new-room-password">Room password</label>
	<input
		id="new-room-password"
		type="text"
		bind:value={password}
		autocomplete="new-password"
		autocapitalize="none"
		autocorrect="off"
		spellcheck="false"
		aria-describedby="new-room-hint"
	/>
	<p id="new-room-hint" class="muted">
		At least {MIN_PASSWORD_LENGTH} characters. Share it with the people who will use the room.
	</p>
	{#if error}
		<p class="error" role="alert">{error}</p>
	{/if}
	<div class="actions">
		<button class="primary" type="submit" disabled={busy || done}>Create room</button>
	</div>
</form>

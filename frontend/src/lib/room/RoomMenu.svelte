<!--
	The room menu (the ⋮ button in the room header): share the room link,
	home-screen install help, appearance, rename the room, change its password,
	delete it, log out. Texts and order match NiceGUI's room menu. Each entry
	closes the menu and opens a dialog. Switching rooms is in RoomSwitcher.
-->
<script lang="ts">
	import { PERSONAL_REMINDER_SETTINGS_ENABLED } from '#lib/reminders/personal-reminders.ts';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import type { RoomHandle } from '#lib/data/index.ts';
	import InstallHelpDialog from '#lib/install/InstallHelpDialog.svelte';
	import MenuButton from '#lib/ui/MenuButton.svelte';
	import ReminderSettings from '#lib/reminders/ReminderSettings.svelte';
	import PolicyEditor from '#lib/reminders/PolicyEditor.svelte';
	import NeedsConnection from '#lib/ui/NeedsConnection.svelte';
	import ThemeMenuItem from '#lib/ui/ThemeMenuItem.svelte';
	import NameDialog from '#lib/ui/NameDialog.svelte';
	import ShareDialog from '#lib/ui/ShareDialog.svelte';
	import { absoluteUrl, shareLinkWithToast } from '#lib/ui/share.ts';
	import { toasts } from '#lib/ui/toasts.svelte.ts';
	import ChangePasswordDialog from './ChangePasswordDialog.svelte';
	import DeleteRoomDialog from './DeleteRoomDialog.svelte';
	import { forgetRoom } from './remembered-rooms.ts';

	let { room, onLogout }: { room: RoomHandle; onLogout: () => void } = $props();

	/** Password and delete are checked by the server: they need a connection. */
	const online = $derived(room.store.canWrite);
	const hintId = $props.id();
	let dialog = $state<
		'share' | 'install' | 'rename' | 'password' | 'delete' | 'reminders' | 'reminder-policy' | null
	>(null);
	let shareUrl = $state('');

	function choose(
		close: () => void,
		next: 'install' | 'rename' | 'password' | 'delete' | 'reminders' | 'reminder-policy'
	) {
		close();
		dialog = next;
	}

	/** The room link needs the password too; it is not a share link. */
	async function share(close: () => void) {
		close();
		const url = absoluteUrl(resolve('/room/[slug]', { slug: room.slug }));
		if (!(await shareLinkWithToast(url, 'room'))) return;
		shareUrl = url;
		dialog = 'share';
	}

	async function rename(name: string) {
		const result = await room.renameRoom(name);
		// A rejection (such as an empty name) shows as a toast from the store.
		if (result.ok) dialog = null;
	}

	async function deleted() {
		dialog = null;
		forgetRoom(room.slug);
		toasts.show('Room deleted', 'danger');
		await goto(resolve('/'));
	}
</script>

<MenuButton label="Room menu">
	{#snippet children(close)}
		<button type="button" onclick={() => share(close)}>Share Room</button>
		<button type="button" onclick={() => choose(close, 'install')}>How to add to home screen</button
		>
		{#if PERSONAL_REMINDER_SETTINGS_ENABLED}
			<button type="button" onclick={() => choose(close, 'reminders')}>Personal reminders</button>
			<button type="button" onclick={() => choose(close, 'reminder-policy')}
				>Personal room reminder policy</button
			>
		{/if}
		<ThemeMenuItem {close} />
		<hr />
		<button type="button" disabled={!room.store.canEdit} onclick={() => choose(close, 'rename')}>
			Rename Room
		</button>
		<!-- These need a connection: the server checks the password. -->
		<button
			type="button"
			disabled={!online}
			title={online ? undefined : 'Needs a connection'}
			aria-describedby={online ? undefined : hintId}
			onclick={() => choose(close, 'password')}
		>
			Change Password
		</button>
		<button
			type="button"
			class="danger-text"
			disabled={!online}
			title={online ? undefined : 'Needs a connection'}
			aria-describedby={online ? undefined : hintId}
			onclick={() => choose(close, 'delete')}
		>
			Delete Room
		</button>
		<NeedsConnection id={hintId} show={!online} />
		<hr />
		<button
			type="button"
			onclick={() => {
				close();
				void goto(resolve('/admin'));
			}}>Admin</button
		>
		<hr />
		<button
			type="button"
			onclick={() => {
				close();
				onLogout();
			}}>Log out</button
		>
	{/snippet}
</MenuButton>

{#if dialog === 'share'}
	<ShareDialog kind="room" url={shareUrl} onClose={() => (dialog = null)} />
{:else if dialog === 'reminders'}
	<ReminderSettings {room} onClose={() => (dialog = null)} />
{:else if dialog === 'reminder-policy'}
	<PolicyEditor {room} scope="room" onClose={() => (dialog = null)} />
{:else if dialog === 'install'}
	<InstallHelpDialog onClose={() => (dialog = null)} />
{:else if dialog === 'rename'}
	<NameDialog
		title="Rename Room"
		label="New name"
		initial={room.store.room?.name ?? ''}
		saveDisabled={!room.store.canEdit}
		onSave={rename}
		onClose={() => (dialog = null)}
	/>
{:else if dialog === 'password'}
	<ChangePasswordDialog {room} disabled={!online} onClose={() => (dialog = null)} />
{:else if dialog === 'delete'}
	<DeleteRoomDialog {room} disabled={!online} onDeleted={deleted} onClose={() => (dialog = null)} />
{/if}

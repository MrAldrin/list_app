// @vitest-environment happy-dom
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { goto } from '$app/navigation';
import { api } from '#lib/data/api.ts';
import { ApiError, NetworkError } from '#lib/data/types.ts';
import { deferred, ROOM, waitFor } from '#lib/data/test-helpers.ts';
import { button, click, fill, submit } from '#lib/test-support/dom.ts';
import { forgetRoom, readRememberedRooms, rememberRoom } from '#lib/room/remembered-rooms.ts';
import AdminRooms from './AdminRooms.svelte';
import AdminInvitations from './AdminInvitations.svelte';

vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
const target = document.createElement('div');
const cabin = { name: 'Cabin', slug: 'cabin-abcd' };
const expired = new ApiError(401, 'admin_required', 'Sign in again');
const invitation = {
	id: 7,
	status: 'active' as const,
	created_at: '2026-05-01T12:00:00Z',
	expires_at: '2026-05-08T12:00:00Z',
	revoked_at: null
};
const issue = 'Generate 7-day invitation';

function show(view: typeof AdminRooms | typeof AdminInvitations) {
	const onSignedOut = vi.fn();
	document.body.append(target);
	const page = mount(view, { target, props: { onSignedOut } });
	onTestFinished(async () => {
		await unmount(page);
		target.remove();
	});
	flushSync();
	return onSignedOut;
}
afterEach(() => {
	vi.restoreAllMocks();
	vi.mocked(goto).mockClear();
	forgetRoom(ROOM.slug);
	forgetRoom(cabin.slug);
});
async function rooms() {
	const load = vi.spyOn(api, 'adminRooms').mockResolvedValue([ROOM, cabin]);
	const signedOut = show(AdminRooms);
	await waitFor(() => expect(target.querySelectorAll('li')).toHaveLength(2));
	return { load, signedOut };
}

it('requires the exact room name even on form submit, retries a lost delete, then removes only the gone room', async () => {
	rememberRoom(ROOM.slug, ROOM.name);
	rememberRoom(cabin.slug, cabin.name);
	const { load } = await rooms();
	const remove = vi
		.spyOn(api, 'adminDeleteRoom')
		.mockRejectedValueOnce(new NetworkError())
		.mockRejectedValueOnce(new ApiError(404, 'room_unavailable', 'Already gone'));
	click(target, 'Delete room Cabin');
	const input = target.querySelector<HTMLInputElement>('dialog input')!;
	for (const wrong of ['cabin', 'Cabin ', 'Home']) {
		fill(input, wrong);
		expect(button(target, 'Delete').disabled).toBe(true);
		submit(target);
	}
	expect(remove).not.toHaveBeenCalled();
	fill(input, cabin.name);
	submit(target);
	await waitFor(() => expect(button(target, 'Delete').disabled).toBe(false));
	expect(input.value).toBe(cabin.name);
	expect(readRememberedRooms()).toEqual([cabin, ROOM]);
	load.mockResolvedValueOnce([ROOM]);
	submit(target);
	await waitFor(() => expect(target.querySelectorAll('li')).toHaveLength(1));
	expect(remove.mock.calls).toEqual([[cabin.slug], [cabin.slug]]);
	expect(readRememberedRooms()).toEqual([ROOM]);
	expect(target.querySelector('dialog')).toBeNull();
});

it('does not send a short password or submit two resets, and clears the form on session loss', async () => {
	const { signedOut, load } = await rooms();
	const pending = deferred<void>();
	const reset = vi.spyOn(api, 'adminResetPassword').mockReturnValue(pending.promise);
	click(target, 'Reset password of Home');
	const input = target.querySelector<HTMLInputElement>('dialog input')!;
	fill(input, '😀😀😀');
	submit(target);
	await waitFor(() => expect(button(target, 'Reset').disabled).toBe(false));
	expect(reset).not.toHaveBeenCalled();
	fill(input, ' valid ');
	submit(target);
	submit(target);
	expect(reset.mock.calls).toEqual([[ROOM.slug, ' valid ']]);
	expect(button(target, 'Reset').disabled).toBe(true);
	pending.reject(expired);
	await waitFor(() => expect(signedOut).toHaveBeenCalledOnce());
	expect(target.querySelector('dialog')).toBeNull();
	expect(load).toHaveBeenCalledOnce();
});

it('navigates to the returned room only after creation succeeds', async () => {
	await rooms();
	const create = vi
		.spyOn(api, 'adminCreateRoom')
		.mockRejectedValueOnce(new NetworkError())
		.mockResolvedValueOnce({ name: 'Work', slug: 'work-123' });
	click(target, 'Create New Room');
	const [name, password] = target.querySelectorAll<HTMLInputElement>('dialog input');
	fill(name, 'Work');
	fill(password, 'secret');
	submit(target);
	await waitFor(() => expect(button(target, 'Create').disabled).toBe(false));
	expect(goto).not.toHaveBeenCalled();
	submit(target);
	await waitFor(() => expect(goto).toHaveBeenCalledWith('/room/work-123?admin=true'));
	expect(create.mock.calls).toEqual([
		['Work', 'secret'],
		['Work', 'secret']
	]);
	expect(target.querySelector('dialog')).toBeNull();
});

it('removes the one-time link if the admin session expires during the refresh', async () => {
	const pending = deferred<(typeof invitation)[]>();
	vi.spyOn(api, 'adminInvitations').mockResolvedValueOnce([]).mockReturnValueOnce(pending.promise);
	vi.spyOn(api, 'adminIssueInvitation').mockResolvedValue({ invitation, token: 'private-link' });
	const signedOut = show(AdminInvitations);
	click(target, issue);
	await waitFor(() =>
		expect(target.querySelector<HTMLInputElement>('dialog input')?.value).toContain(
			'/create-room/private-link'
		)
	);
	pending.reject(expired);
	await waitFor(() => expect(signedOut).toHaveBeenCalledOnce());
	expect(target.querySelector('dialog')).toBeNull();
});

it('locks generation and revocation together and refreshes the chosen invitation after retry', async () => {
	const load = vi.spyOn(api, 'adminInvitations').mockResolvedValue([invitation]);
	const pending = deferred<void>();
	const revoke = vi
		.spyOn(api, 'adminRevokeInvitation')
		.mockReturnValueOnce(pending.promise)
		.mockResolvedValueOnce(undefined);
	const signedOut = show(AdminInvitations);
	const label = 'Revoke invitation #7';
	await waitFor(() => expect(target.textContent).toContain('Invitation #7: Active'));
	click(target, label);
	expect(button(target, issue).disabled).toBe(true);
	expect(button(target, label).disabled).toBe(true);
	pending.reject(new NetworkError());
	await waitFor(() => expect(button(target, label).disabled).toBe(false));
	expect(signedOut).not.toHaveBeenCalled();
	load.mockResolvedValueOnce([
		{ ...invitation, status: 'revoked', revoked_at: '2026-05-02T12:00:00Z' }
	]);
	click(target, label);
	await waitFor(() => expect(target.textContent).toContain('Invitation #7: Revoked'));
	expect(revoke.mock.calls).toEqual([[7], [7]]);
	expect(target.querySelector('.revoke')).toBeNull();
});

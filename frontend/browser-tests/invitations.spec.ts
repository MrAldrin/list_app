/**
 * Svelte creation invitations: the admin issues and revokes a link; anyone with
 * the link creates a room and then signs in with its password. An invitation
 * never opens a room by itself.
 */
import type { Page } from '@playwright/test';
import { PHONE, adminSignIn, appUrl } from './support/app';
import { expect, test } from './support/fixtures';
import type { TestServer } from './support/server';

const INVALID = 'This invitation is invalid or no longer active.';

/** Generate an invitation on the admin page; return its link. */
async function issueInvitation(page: Page, server: TestServer): Promise<string> {
	await page.goto(appUrl(server, 'admin'));
	await adminSignIn(page, server);
	await page.getByRole('button', { name: 'Generate 7-day invitation' }).click();
	const dialog = page.getByRole('dialog', { name: /^Invitation #\d+$/ });
	await expect(dialog).toBeVisible();
	await expect(dialog.getByText('It is only shown once')).toBeVisible();
	const link = await dialog.getByLabel('Invitation link').inputValue();
	expect(link).toMatch(new RegExp(`^${RegExp.escape(server.url)}/create-room/[\\w-]{43,}$`));
	await dialog.getByRole('button', { name: 'Close' }).click();
	await expect(page.getByRole('dialog')).toHaveCount(0);
	return link;
}

async function fillForm(page: Page, name: string, password: string, confirmation = password) {
	await page.getByLabel('Room name').fill(name);
	await page.getByLabel('Room password').fill(password);
	await page.getByLabel('Confirm password').fill(confirmation);
}

test('issue create room and revoke', async ({ server, openSession }) => {
	const owner = await openSession('admin', PHONE);
	const visitor = await openSession('visitor', PHONE);
	const late = await openSession('late', PHONE);

	const link = await issueInvitation(owner, server);
	const invitationId = Number(
		server.query('SELECT id FROM room_invitations ORDER BY id DESC')[0][0]
	);
	const entry = owner
		.getByRole('listitem')
		.filter({ hasText: `Invitation #${invitationId}: Active` });
	await expect(entry).toBeVisible();
	await expect(entry.getByText(/^Created \d{4}-\d\d-\d\d \d\d:\d\d UTC$/)).toBeVisible();
	await expect(entry.getByText(/^Expires \d{4}-\d\d-\d\d \d\d:\d\d UTC$/)).toBeVisible();
	// The token itself is never stored, only its hash.
	const token = link.split('/').at(-1)!;
	expect(
		server.query('SELECT COUNT(*) FROM room_invitations WHERE token_hash = ?', [token])
	).toEqual([[0]]);

	// A visitor without any sign-in opens the link. Mismatched passwords
	// create nothing.
	await visitor.goto(link);
	await expect(visitor.getByRole('heading', { name: 'Create your room' })).toBeVisible();
	await fillForm(visitor, 'Beach', 'beach-pw', 'other-pw');
	await visitor.getByRole('button', { name: 'Create room' }).click();
	await expect(visitor.getByText('Passwords do not match')).toBeVisible();
	expect(server.query('SELECT COUNT(*) FROM rooms')).toEqual([[1]]);

	// A blank name shows the message.
	await fillForm(visitor, '  ', 'beach-pw');
	await visitor.getByRole('button', { name: 'Create room' }).click();
	await expect(visitor.getByText('Room name must contain 1-100 characters.')).toBeVisible();

	// Create the room: the room page asks for its password, never opens it.
	await fillForm(visitor, 'Beach', 'beach-pw');
	await visitor.getByLabel('Confirm password').press('Enter');
	await expect(visitor).toHaveURL(/\/room\/[\w-]+$/);
	await expect(visitor.getByLabel('Room Password')).toBeVisible();
	const slug = visitor.url().split('/').at(-1)!;
	expect(server.query('SELECT name FROM rooms WHERE slug = ?', [slug])).toEqual([['Beach']]);
	await visitor.getByLabel('Room Password').fill('beach-pw');
	await visitor.getByLabel('Room Password').press('Enter');
	await expect(visitor.getByRole('button', { name: 'Add New List' })).toBeVisible();

	// The new room shows in the admin overview after a refresh.
	await owner.getByRole('button', { name: 'Refresh rooms' }).click();
	await expect(owner.getByRole('link', { name: 'Beach' })).toBeVisible();

	// Someone opens the link, then the admin revokes it before they submit.
	await late.goto(link);
	await fillForm(late, 'Late', 'late-pw');
	await owner.getByRole('button', { name: `Revoke invitation #${invitationId}` }).click();
	await expect(
		owner.getByRole('listitem').filter({ hasText: `Invitation #${invitationId}: Revoked` })
	).toBeVisible();
	await expect(owner.getByRole('button', { name: /^Revoke/ })).toHaveCount(0);

	await late.getByRole('button', { name: 'Create room' }).click();
	await expect(late.getByText(INVALID)).toBeVisible();
	await expect(late.getByRole('button', { name: 'Create room' })).toBeDisabled();
	expect(server.query("SELECT COUNT(*) FROM rooms WHERE name = 'Late'")).toEqual([[0]]);

	// Reopening the link shows the message and no form; the room created
	// with it keeps working.
	await late.reload();
	await expect(late.getByText(INVALID)).toBeVisible();
	await expect(late.getByText('Ask the app admin for a new invitation.')).toBeVisible();
	await expect(late.getByLabel('Room name')).toHaveCount(0);
	await visitor.reload();
	await expect(visitor.getByRole('button', { name: 'Add New List' })).toBeVisible();
});

test('exhausted invitation label', async ({ server, openSession }) => {
	const owner = await openSession('admin', PHONE);
	const visitor = await openSession('visitor', PHONE);
	const link = await issueInvitation(owner, server);
	const token = link.split('/').at(-1)!;
	const createUrl = `${server.url}/api/v1/invitations/${token}/rooms`;
	for (let i = 0; i < 5; i += 1) {
		const created = await visitor.request.post(createUrl, {
			headers: { Origin: server.url },
			data: { name: `Room ${i + 1}`, password: 'test-room-pw' }
		});
		expect(created.status()).toBe(200);
	}

	await owner.reload();
	const label = 'Inactive';
	const entry = owner
		.getByRole('listitem')
		.filter({ has: owner.getByText(new RegExp(`^Invitation #\\d+: ${label}$`)) });
	await expect(entry).toBeVisible();
	await expect(entry.getByRole('button', { name: /^Revoke/ })).toBeVisible();

	await visitor.goto(link);
	await expect(visitor.getByText(INVALID)).toBeVisible();
	await expect(visitor.getByLabel('Room name')).toHaveCount(0);
});

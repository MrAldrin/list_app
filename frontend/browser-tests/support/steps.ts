/** UI steps that belong to one feature but that tests of other features also use. */
import { expect, type Locator, type Page, type Response } from '@playwright/test';
import { adminSignIn, appUrl, dismissToasts } from './app';
import type { TestServer } from './server';

/** Details for reminder tests that wait for a later delivery step. */
export const PAUSED = {
	type: 'skip',
	description: 'P2: re-enable in S3 (plans/batches/reminders-s3.md#deferred-polish-from-p2)'
};

/** True for a successful write (op) response from the API. */
export function savedOp(response: Response): boolean {
	return response.request().method() === 'POST' && response.url().endsWith('/ops') && response.ok();
}

export const CABIN_PASSWORD = 'cabin-room-password';

export async function createRoomAsAdmin(
	owner: Page,
	server: TestServer,
	name: string,
	password: string
): Promise<string> {
	await owner.goto(appUrl(server, 'admin'));
	await adminSignIn(owner, server);
	await owner.getByRole('button', { name: 'Create New Room' }).click();
	await owner.getByLabel('Room name').fill(name);
	await owner.getByLabel('Password', { exact: true }).fill(password);
	await owner.getByLabel('Password', { exact: true }).press('Enter');
	await expect(owner.getByText('Room created')).toBeVisible();
	return server.query('SELECT slug FROM rooms WHERE name = ?', [name])[0][0];
}

export const RESET_MESSAGE = 'This list was deleted or this share link was reset.';
export const UNAVAILABLE_MESSAGE = 'This list was deleted or you no longer have access.';

/** Hide the phone share sheet, so the link dialog shows on every engine. */
export async function withoutShareSheet(page: Page): Promise<Page> {
	await page.context().addInitScript('delete Navigator.prototype.share');
	return page;
}

export async function resetLink(page: Page): Promise<void> {
	await page.getByRole('button', { name: 'List menu' }).click();
	await page.getByRole('button', { name: 'Reset share link' }).click();
	const dialog = page.getByRole('dialog');
	await expect(dialog.getByRole('heading', { name: 'Reset share link?' })).toBeVisible();
	await expect(
		dialog.getByText('Everyone using the old link will lose access. Room access stays unchanged.')
	).toBeVisible();
	await dialog.getByRole('button', { name: 'Reset share link' }).click();
	const toast = page.getByText('Share link reset', { exact: true });
	await expect(toast).toBeVisible();
	await expect(dialog).toHaveCount(0);
	// Clear this confirmation so a later reset must produce its own toast.
	await toast.locator('..').getByRole('button', { name: 'Dismiss' }).click();
	await expect(toast).toHaveCount(0);
}

export const BELL = /^Due items:/;

/** A local calendar day as YYYY-MM-DD, `offset` days from today. */
export function days(offset: number): string {
	const day = new Date();
	day.setDate(day.getDate() + offset);
	return isoDate(day);
}

export function isoDate(day: Date): string {
	const pad = (value: number) => String(value).padStart(2, '0');
	return `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
}

export async function setDate(page: Page, name: string, day: string): Promise<void> {
	await dismissToasts(page);
	await page.getByRole('button', { name: new RegExp(`^${name}`) }).click();
	const dialog = page.getByRole('dialog');
	await dialog.getByLabel('Date', { exact: true }).fill(day);
	const saved = page.waitForResponse(savedOp);
	await dialog.getByRole('button', { name: 'Save' }).click();
	await saved;
	await expect(dialog).toBeHidden();
}

export async function openSettings(page: Page): Promise<Locator> {
	await page.getByRole('button', { name: 'Room menu' }).click();
	await page.getByRole('button', { name: 'Personal reminders' }).click();
	const dialog = page.getByRole('dialog', { name: 'Personal reminders' });
	await expect(dialog.getByText('Status: Not enrolled')).toBeVisible();
	return dialog;
}

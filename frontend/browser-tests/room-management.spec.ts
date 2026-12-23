/**
 * Svelte room menu: rename the room, change its password, delete it.
 *
 * Two phones are signed in to the same room; the second one sees each change.
 */
import type { Page, Route } from '@playwright/test';
import { PHONE, appUrl, createList, roomAppUrl, signIn, waitUntil } from './support/app';
import { expect, test } from './support/fixtures';
import { pageState, waitForApiIdle } from './support/sessions';

const NEW_PASSWORD = 'a-new-room-password';

async function openRoomMenu(page: Page, entry: string): Promise<void> {
	await page.getByRole('button', { name: 'Room menu' }).click();
	await page.getByRole('button', { name: entry }).click();
}

test('rename change password and delete room', async ({ server, openSession }) => {
	const slug = server.roomSlug;
	const roomUrl = appUrl(server, `room/${slug}`);
	const owner = await openSession('owner', PHONE);
	const other = await openSession('other', PHONE);
	await signIn(owner, server);
	await signIn(other, server);

	// Rename: a blank name is refused and the dialog stays open.
	await openRoomMenu(owner, 'Rename Room');
	await expect(owner.getByLabel('New name')).toHaveValue('Home');
	await owner.getByLabel('New name').fill('  ');
	await owner.getByLabel('New name').press('Enter');
	await expect(owner.getByText('Name cannot be empty')).toBeVisible();
	await owner.getByLabel('New name').fill('  Our Cabin ');
	await owner.getByRole('button', { name: 'Save' }).click();
	await expect(owner.getByRole('dialog')).toHaveCount(0);
	await expect(owner.getByRole('heading', { name: 'Our Cabin' })).toBeVisible();
	await expect(other.getByRole('heading', { name: 'Our Cabin' })).toBeVisible();
	expect(server.query('SELECT name, slug FROM rooms')).toEqual([['Our Cabin', slug]]);

	// Change password: a wrong current password changes nothing.
	await openRoomMenu(owner, 'Change Password');
	await owner.getByLabel('Current Password').fill('wrong');
	await owner.getByLabel('New Password').fill(NEW_PASSWORD);
	await owner.getByRole('button', { name: 'Change' }).click();
	await expect(owner.getByText('Incorrect current password')).toBeVisible();
	await owner.getByLabel('Current Password').fill(server.password);
	await owner.getByRole('button', { name: 'Change' }).click();
	await expect(owner.getByText('Password changed successfully')).toBeVisible();
	await expect(owner.getByRole('dialog')).toHaveCount(0);

	// This phone stays signed in; the other one must sign in again.
	await expect(other.getByLabel('Room Password')).toBeVisible();
	await createList(owner, 'Groceries');
	await waitForApiIdle(owner);
	await owner.goto(roomUrl);
	await expect(owner.getByRole('link', { name: 'Groceries' })).toBeVisible();
	await other.getByLabel('Room Password').fill(server.password);
	await other.getByLabel('Room Password').press('Enter');
	await expect(other.getByRole('alert')).toHaveText('Wrong room or password.');
	await other.getByLabel('Room Password').fill(NEW_PASSWORD);
	await other.getByLabel('Room Password').press('Enter');
	await expect(other.getByRole('link', { name: 'Groceries' })).toBeVisible();

	// Delete: Cancel keeps the room; a wrong password changes nothing.
	await openRoomMenu(owner, 'Delete Room');
	await expect(
		owner.getByText('This will delete ALL lists and items inside this room.')
	).toBeVisible();
	await owner.getByRole('button', { name: 'Cancel' }).click();
	await openRoomMenu(owner, 'Delete Room');
	await owner.getByLabel('Enter Room Password to Confirm').fill(server.password);
	await owner.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
	await expect(owner.getByText('Incorrect password')).toBeVisible();
	expect(server.query('SELECT COUNT(*) FROM rooms')).toEqual([[1]]);

	await owner.getByLabel('Enter Room Password to Confirm').fill(NEW_PASSWORD);
	await owner.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
	await expect(owner.getByText('Room deleted')).toBeVisible();
	await expect(owner).toHaveURL(/\/$/);
	await expect(owner.getByText('Open your room link to continue')).toBeVisible();
	expect(server.query('SELECT COUNT(*) FROM rooms')).toEqual([[0]]);
	expect(server.query('SELECT COUNT(*) FROM lists')).toEqual([[0]]);

	// The other phone is signed out; the room is gone like a wrong password.
	await expect(other.getByLabel('Room Password')).toBeVisible();
	await other.getByLabel('Room Password').fill(NEW_PASSWORD);
	await other.getByLabel('Room Password').press('Enter');
	await expect(other.getByRole('alert')).toHaveText('Wrong room or password.');
});

/** How many saved room views this browser keeps in IndexedDB. */
async function savedViews(page: Page): Promise<number> {
	return await page.evaluate(async () => {
		const db = await new Promise<IDBDatabase>((resolve, reject) => {
			const request = indexedDB.open('listr-snapshots');
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => reject(request.error);
		});
		const count = await new Promise<number>((resolve, reject) => {
			const request = db.transaction('snapshots').objectStore('snapshots').count();
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => reject(request.error);
		});
		db.close();
		return count;
	});
}

for (const serverDeletes of [false, true] as const) {
	test(`reload during delete room shows the server state (${serverDeletes})`, async ({
		server,
		openSession
	}) => {
		// A reload while the room DELETE is pending shows the server's real state.
		//
		// not_sent: the room still exists, so the room opens as before.
		// delivered: the server deleted the room, but its answer is lost in the reload;
		// the saved view must not stay visible as if the room still existed.
		// Playwright's WebKit ignores page.route for a page the worker controls.
		const page = await openSession('owner', { serviceWorkers: 'block', ...PHONE });
		// the reload cancels the held DELETE in WebKit
		pageState(page).expectsReloadCancel = true;
		const held: Route[] = [];

		async function holdFirstDelete(route: Route) {
			if (route.request().method() !== 'DELETE' || held.length > 0) {
				await route.continue();
				return;
			}
			if (serverDeletes) {
				// the server deletes the room; the page never gets the answer
				await route.fetch();
			}
			held.push(route);
		}

		await page.route(/\/api\/v1\/rooms\/[^/]+$/, holdFirstDelete);
		await signIn(page, server);
		await createList(page, 'Groceries');
		await page.goto(roomAppUrl(server));
		await expect(page.getByRole('link', { name: 'Groceries' })).toBeVisible();
		await waitForApiIdle(page);

		await openRoomMenu(page, 'Delete Room');
		await page.getByLabel('Enter Room Password to Confirm').fill(server.password);
		await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
		await waitUntil(page, () => held.length > 0, 'the room DELETE was not sent', 5_000);
		expect(server.query('SELECT COUNT(*) FROM rooms')).toEqual([[serverDeletes ? 0 : 1]]);

		await page.reload();
		if (serverDeletes) {
			await expect(page.getByLabel('Room Password')).toBeVisible();
			await expect(page.getByRole('link', { name: 'Groceries' })).toHaveCount(0);
			await expect(page.getByText('Offline — showing')).toHaveCount(0);
			// The saved view of the deleted room is removed from this browser too.
			await waitUntil(
				page,
				async () => (await savedViews(page)) === 0,
				'the saved view of the deleted room was kept',
				10_000
			);
			await page.getByLabel('Room Password').fill(server.password);
			await page.getByLabel('Room Password').press('Enter');
			await expect(page.getByRole('alert')).toHaveText('Wrong room or password.');
			await expect(page.getByRole('link', { name: 'Groceries' })).toHaveCount(0);
		} else {
			await expect(page.getByRole('link', { name: 'Groceries' })).toBeVisible();
			expect(server.query('SELECT name FROM lists')).toEqual([['Groceries']]);
		}
	});
}

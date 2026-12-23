/**
 * Svelte due center: the bell, list counts, date labels and reveal navigation.
 *
 * The due views replace the old list-open and periodic toasts. Nothing here
 * expects a due warning toast; the bell and the counts carry the due information.
 */
import type { Page } from '@playwright/test';
import {
	PHONE,
	addItem,
	apiSeed,
	apiSignIn,
	appUrl,
	createList,
	itemNames,
	memberWithList,
	openList,
	roomAppUrl,
	shareLink,
	signIn,
	viewOffline
} from './support/app';
import { expect, test } from './support/fixtures';
import type { TestServer } from './support/server';
import {
	BELL,
	CABIN_PASSWORD,
	createRoomAsAdmin,
	days,
	resetLink,
	savedOp,
	setDate,
	withoutShareSheet
} from './support/steps';

/** Sign in and build the lists through the API; open one list page. */
async function seeded(
	page: Page,
	server: TestServer,
	lists: Parameters<typeof apiSeed>[2],
	openName: string | null = 'Groceries'
): Promise<Record<string, string>> {
	await apiSignIn(page, server);
	const urls = await apiSeed(page, server, lists);
	if (openName) {
		await openList(page, urls[openName], openName);
	}
	return urls;
}

test(
	'bell counts overdue and today and groups the panel',
	{ tag: ['@smoke', '@all-engines', '@core'] },
	async ({ server, openSession }) => {
		const page = await openSession('phone', PHONE);
		await signIn(page, server);
		await createList(page, 'Groceries');
		await addItem(page, 'milk');
		await addItem(page, 'eggs');
		await addItem(page, 'bread');
		await setDate(page, 'milk', days(-2));
		await setDate(page, 'eggs', days(0));
		await setDate(page, 'bread', days(10));

		// Overdue and today count; the item due in 10 days does not.
		const bell = page.getByRole('button', { name: BELL });
		await expect(bell).toHaveAccessibleName('Due items: 2 due, 1 overdue');
		await expect(bell.locator('.badge')).toHaveText('2');

		// The panel groups by day; empty groups do not show. Opening it keeps the count.
		await bell.click();
		const panel = page.getByRole('dialog');
		await expect(panel.getByRole('heading', { name: /^Overdue/ })).toBeVisible();
		await expect(panel.getByRole('heading', { name: /^Today/ })).toBeVisible();
		await expect(panel.getByRole('heading', { name: /^Tomorrow/ })).toHaveCount(0);
		await expect(panel.getByRole('heading', { name: /^Next 7 days/ })).toHaveCount(0);
		await expect(panel.getByRole('heading', { name: /^Later/ })).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(bell.locator('.badge')).toHaveText('2');
	}
);

test('bell uses browser day before reminder setup', async ({ server, openSession }) => {
	const page = await openSession('phone', { timezoneId: 'America/Los_Angeles', ...PHONE });
	// July 21 in Los Angeles, July 22 in Oslo. Today is not Oslo's date.
	await page.clock.setFixedTime('2090-07-22T02:00:00Z');
	await seeded(page, server, { Groceries: ['milk'] });
	await setDate(page, 'milk', '2090-07-21');

	const bell = page.getByRole('button', { name: BELL });
	await expect(bell).toHaveAccessibleName('Due items: 1 due, 0 overdue');
	await bell.click();
	await expect(page.getByRole('dialog').getByRole('heading', { name: /^Today/ })).toBeVisible();
});

test('reveal clears the search and focuses the item', async ({ server, openSession }) => {
	const page = await openSession('phone', PHONE);
	await seeded(page, server, { Groceries: ['milk', { name: 'eggs', date: days(0) }] });
	// A search hides eggs; the reveal from the bell clears it.
	const field = page.getByLabel('Add or Search');
	await field.fill('milk');
	await page.getByRole('button', { name: BELL }).click();
	await page.getByRole('dialog').getByRole('link', { name: /^eggs/ }).click();
	await expect(field).toHaveValue('');
	await expect(page.getByRole('button', { name: /^eggs/ })).toBeFocused();
	await expect(page.getByText('Showing the item. Cleared the search.')).toBeVisible();
});

test('whole room bell ignores another room', async ({ server, openSession }) => {
	const admin = await openSession('admin', PHONE);
	const cabinSlug = await createRoomAsAdmin(admin, server, 'Cabin', CABIN_PASSWORD);
	const cabin = await openSession('cabin', PHONE);
	await cabin.goto(appUrl(server, `room/${cabinSlug}`));
	await cabin.getByLabel('Room Password').fill(CABIN_PASSWORD);
	await cabin.getByLabel('Room Password').press('Enter');
	await expect(cabin.getByRole('button', { name: 'Add New List' })).toBeVisible();
	await createList(cabin, 'Chores');
	await addItem(cabin, 'cabin-item');
	await setDate(cabin, 'cabin-item', days(0));

	const owner = await openSession('owner', PHONE);
	await seeded(owner, server, { Groceries: [{ name: 'milk', date: days(0) }] }, null);
	await owner.goto(roomAppUrl(server));
	const bell = owner.getByRole('button', { name: BELL });
	await expect(bell).toHaveAccessibleName('Due items: 1 due, 0 overdue');
	await bell.click();
	const panel = owner.getByRole('dialog');
	await expect(panel.getByRole('link', { name: /^milk/ })).toBeVisible();
	await expect(panel.getByRole('link', { name: /^cabin-item/ })).toHaveCount(0);
});

test('saved panel says saved and offline date edits count', async ({ server, openSession }) => {
	const [page, url] = await memberWithList(openSession, server, 'device', ['milk', 'bread']);
	await setDate(page, 'milk', days(0));
	await viewOffline(page, url);

	const bell = page.getByRole('button', { name: BELL });
	await expect(bell).toHaveAccessibleName('Due items: 1 due, 0 overdue');
	await bell.click();
	await expect(page.getByRole('dialog').getByRole('note')).toHaveText(
		'Saved data. It may not be up to date.'
	);
	await page.keyboard.press('Escape');

	// A date set while offline is saved on this device and counts at once.
	await page.getByRole('button', { name: /^bread/ }).click();
	const dialog = page.getByRole('dialog');
	await dialog.getByLabel('Date').fill(days(0));
	await dialog.getByRole('button', { name: 'Save' }).click();
	await expect(dialog).toBeHidden();
	await expect(bell).toHaveAccessibleName('Due items: 2 due, 0 overdue');
});

test('live changes update the open panel without moving focus', async ({ server, openSession }) => {
	const viewer = await openSession('viewer', PHONE);
	const urls = await seeded(viewer, server, { Groceries: ['milk'] });
	const other = await openSession('other', PHONE);
	await apiSignIn(other, server);
	await openList(other, urls.Groceries, 'Groceries');
	await expect(itemNames(other)).toHaveText(['milk']);

	await viewer.getByRole('button', { name: BELL }).click();
	const panel = viewer.getByRole('dialog');
	await expect(panel.getByText('No dated items.')).toBeVisible();
	await viewer.evaluate("document.activeElement.dataset.keep = '1'");

	// Another device dates milk for today: the panel and the count change.
	await setDate(other, 'milk', days(0));
	await expect(panel.getByRole('heading', { name: /^Today/ })).toBeVisible();
	await expect(viewer.getByRole('button', { name: BELL })).toHaveAccessibleName(
		'Due items: 1 due, 0 overdue'
	);
	expect(await viewer.evaluate('document.activeElement.dataset.keep')).toBe('1');

	// The room bell also updates when another device deletes the last dated list.
	await viewer.goto(roomAppUrl(server));
	const bell = viewer.getByRole('button', { name: BELL });
	await expect(bell).toHaveAccessibleName('Due items: 1 due, 0 overdue');
	await other.goto(roomAppUrl(server));
	await other.getByRole('button', { name: 'Delete Groceries' }).click();
	await other.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
	await expect(bell).toHaveAccessibleName('Due items: none due');
});

test(
	'bell opens and closes from the keyboard',
	{ tag: ['@all-engines', '@core'] },
	async ({ server, openSession }) => {
		const page = await openSession('phone', PHONE);
		await seeded(page, server, { Groceries: ['milk', { name: 'eggs', date: days(0) }] });
		const bell = page.getByRole('button', { name: BELL });
		await bell.focus();
		await page.keyboard.press('Enter');
		const panel = page.getByRole('dialog');
		await expect(panel.getByRole('heading', { name: /^Today/ })).toBeVisible();

		// Escape closes the panel and gives the focus back to the bell.
		await page.keyboard.press('Escape');
		await expect(panel).toBeHidden();
		await expect(bell).toBeFocused();

		// From the keyboard, a row reveals its item and focuses it.
		await bell.press('Enter');
		await page.getByRole('dialog').getByRole('link', { name: /^eggs/ }).focus();
		await page.keyboard.press('Enter');
		await expect(page.getByRole('button', { name: /^eggs/ })).toBeFocused();
	}
);

test('reset share link sends the old link to unavailable', async ({ server, openSession }) => {
	const owner = await withoutShareSheet(await openSession('owner', PHONE));
	await seeded(owner, server, { Groceries: [{ name: 'milk', date: days(0) }] });
	const link = await shareLink(owner);

	const guest = await openSession('guest', PHONE);
	await guest.goto(link);
	await expect(guest.getByRole('button', { name: BELL })).toHaveAccessibleName(
		'Due items: 1 due, 0 overdue'
	);

	await resetLink(owner);
	await guest.goto(link);
	await expect(
		guest.getByText('This list was deleted or you no longer have access.')
	).toBeVisible();
	await expect(guest.getByRole('button', { name: BELL })).toHaveCount(0);
});

test(
	'timed due requires zone and shows server confirmation',
	{ tag: ['@all-engines', '@core'] },
	async ({ server, openSession }) => {
		const page = await openSession('phone', PHONE);
		await seeded(page, server, { Groceries: ['milk'] });
		await page.getByRole('button', { name: /^milk/ }).click();
		const dialog = page.getByRole('dialog', { name: 'Edit Item' });
		await dialog.getByLabel('Date').fill('2026-10-18');
		await expect(dialog.getByLabel('Due time (optional)')).toHaveAttribute('inputmode', 'text');
		await dialog.getByLabel('Due time (optional)').fill('09:00');
		await expect(dialog.getByText('Time zone: Europe/Oslo', { exact: true })).toBeVisible();
		await expect(dialog.getByRole('button', { name: 'Save' })).toBeEnabled();
		await dialog.getByText('Change time zone', { exact: true }).click();
		await dialog.getByLabel(/Time zone/).fill('Europe/Oslo');
		await expect(dialog.getByText('The time will be confirmed when saved.')).toBeVisible();
		const savedPromise = page.waitForResponse(savedOp);
		await dialog.getByRole('button', { name: 'Save' }).click();
		await savedPromise;
		await expect(dialog).toBeHidden();
		await page.getByRole('button', { name: /^milk/ }).click();
		await expect(dialog.getByText(/Saved time \(UTC\):/)).toBeVisible();
		await expect(dialog.getByLabel('Due time (optional)')).toHaveValue('09:00');
		await expect(dialog.getByLabel(/Time zone/)).toHaveValue('Europe/Oslo');
	}
);

test(
	'zone validation online and offline',
	{ tag: '@all-engines' },
	async ({ server, openSession }) => {
		const [page, url] = await memberWithList(openSession, server, 'zone-validation');
		for (const offline of [false, true]) {
			if (offline) {
				await viewOffline(page, url);
			}
			await page.getByRole('button', { name: 'milk', exact: true }).click();
			const dialog = page.getByRole('dialog', { name: 'Edit Item' });
			await dialog.getByLabel('Date').fill('2026-10-18');
			await dialog.getByLabel('Due time (optional)').fill('09:00');
			await dialog.getByText('Change time zone', { exact: true }).click();
			const zone = dialog.getByLabel(/Time zone/);
			for (const invalid of ['', 'Not/AZone', 'a'.repeat(65)]) {
				await zone.fill(invalid);
				await expect(dialog.getByRole('button', { name: 'Save' })).toBeDisabled();
				await expect(zone).toHaveAttribute('aria-invalid', 'true');
				await expect(
					dialog.getByText('Enter a valid time zone, up to 64 characters, such as Europe/Oslo.')
				).toBeVisible();
			}
			for (const valid of ['UTC', 'Asia/Kathmandu']) {
				await zone.fill(valid);
				await expect(dialog.getByRole('button', { name: 'Save' })).toBeEnabled();
			}
			await dialog.getByRole('button', { name: 'Cancel' }).click();
			await expect(dialog).toHaveCount(0);
		}
	}
);

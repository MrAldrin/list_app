/**
 * Fixes from the owner's phone test (decision 149): "Log out" in the room
 * menu, separate admin navigation, and the list top bar.
 */
import { PHONE, adminSignIn, createList, roomAppUrl, signIn, boxOf } from './support/app';
import { expect, test } from './support/fixtures';

const SMALL_PHONE = { viewport: { width: 375, height: 700 }, hasTouch: true };

// At the 100-character name limit.
const LONG_NAME = 'A very long list name that cannot fit between the arrow and the menus '
	.repeat(2)
	.slice(0, 100);

test('log out is the last entry of the room menu', async ({ server, openSession }) => {
	const page = await openSession('phone', PHONE);
	await signIn(page, server);

	// No Log out button in the header any more.
	await expect(page.getByRole('button', { name: 'Log out' })).toHaveCount(0);
	await page.getByRole('button', { name: 'Room menu' }).click();
	// The ⋮ menu is the panel that has "Share Room" (the room switcher is a panel too).
	const menu = page.locator('.menu', { has: page.getByRole('button', { name: 'Share Room' }) });
	const entries = menu.getByRole('button');
	await expect(entries.last()).toHaveText('Log out');
	await entries.last().click();
	await expect(page.getByLabel('Room Password')).toBeVisible();
});

test('admin menu is always available and sign out keeps rooms', async ({ server, openSession }) => {
	const owner = await openSession('admin', PHONE);
	await signIn(owner, server);
	await expect(owner.getByRole('link', { name: 'Back to admin' })).toHaveCount(0);

	// Any member can find the entry, but admin still requires its password.
	await owner.getByRole('button', { name: 'Room menu' }).click();
	await owner.getByRole('button', { name: 'Admin', exact: true }).click();
	await expect(owner.getByLabel('Admin Password')).toBeVisible();
	await adminSignIn(owner, server);
	await expect(owner.getByText('Admin access lasts 30 minutes')).toBeVisible();

	await owner.goto(roomAppUrl(server));
	await expect(owner.getByRole('link', { name: 'Back to admin' })).toHaveCount(0);
	await createList(owner, 'Groceries');
	await owner.getByRole('link', { name: 'Back to room' }).click();
	await expect(owner).toHaveURL(roomAppUrl(server));
	await expect(owner.getByRole('button', { name: 'Room menu' })).toBeVisible();
	await owner.reload();
	await expect(owner.getByRole('link', { name: 'Back to admin' })).toHaveCount(0);

	// Returning within the session does not ask for the password again.
	await owner.getByRole('button', { name: 'Room menu' }).click();
	await owner.getByRole('button', { name: 'Admin', exact: true }).click();
	await expect(owner).toHaveURL(/\/admin$/);
	await owner.getByRole('button', { name: 'Sign out of admin' }).click();
	await expect(owner.getByLabel('Admin Password')).toBeVisible();

	// Admin logout leaves both the room and its list accessible.
	await owner.goto(roomAppUrl(server));
	await expect(owner.getByRole('button', { name: 'Add New List' })).toBeVisible();
	await owner.getByRole('link', { name: 'Groceries' }).click();
	await expect(owner.getByLabel('Add or Search')).toBeVisible();
	await owner.getByRole('link', { name: 'Back to room' }).click();
	await owner.getByRole('button', { name: 'Room menu' }).click();
	await owner.getByRole('button', { name: 'Admin', exact: true }).click();
	await expect(owner.getByLabel('Admin Password')).toBeVisible();
});

test(
	'list top bar holds the name between arrow and menus',
	{ tag: '@all-engines' },
	async ({ server, openSession }) => {
		const page = await openSession('small', SMALL_PHONE);
		await signIn(page, server);
		await createList(page, LONG_NAME);

		const bar = page.locator('header.bar');
		const heading = bar.getByRole('heading', { level: 1 });
		const back = bar.getByRole('link', { name: 'Back to room' });
		const menu = bar.getByRole('button', { name: 'List menu' });

		// In the bar, in order: arrow, name, menu; the name is cut off with "…"
		// and nothing leaves the screen.
		const [left, middle, right] = [await boxOf(back), await boxOf(heading), await boxOf(menu)];
		expect(left.x + left.width).toBeLessThanOrEqual(middle.x + 1);
		expect(middle.x + middle.width).toBeLessThanOrEqual(right.x + 1);
		expect(right.x + right.width).toBeLessThanOrEqual(SMALL_PHONE.viewport.width);
		expect(await heading.evaluate((h) => h.scrollWidth > h.clientWidth)).toBe(true);
		expect(await heading.evaluate((h) => getComputedStyle(h).textOverflow)).toBe('ellipsis');
		expect(await page.evaluate('document.documentElement.scrollWidth')).toBeLessThanOrEqual(375);
		// The full name stays available as the heading's name.
		await expect(heading).toHaveText(LONG_NAME);

		// Options and the bell live in the bottom bar, not the top bar. The menu
		// has dark mode; no button for it sits in the bar.
		await expect(bar.getByRole('button', { name: 'Options' })).toHaveCount(0);
		const bottom = page.locator('.bottom-bar');
		await bottom.getByRole('button', { name: 'Options' }).click();
		await bottom.getByRole('button', { name: 'Done' }).click();
		await expect(bottom.getByRole('button', { name: 'Options' })).toBeVisible();
		await expect(bar.getByRole('button', { name: 'Dark mode' })).toHaveCount(0);
		await menu.click();
		await expect(page.getByRole('button', { name: 'Dark mode' })).toBeVisible();
		await expect(page.getByRole('button', { name: 'Appearance' })).toBeVisible();
		await expect(page.getByRole('button', { name: 'Share List' })).toBeVisible();
		await page.keyboard.press('Escape');

		// The bar stays on top while the page scrolls, with the name in it.
		for (let number = 0; number < 30; number += 1) {
			const field = page.getByLabel('Add or Search');
			await field.fill(`item ${number}`);
			await field.press('Enter');
		}
		await page.mouse.wheel(0, 2000);
		await expect(heading).toBeInViewport();
		// The add field stays below the bar.
		await expect(page.getByLabel('Add or Search')).toBeAttached();
	}
);

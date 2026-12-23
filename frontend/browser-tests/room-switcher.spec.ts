/**
 * Svelte room switcher: the room name in the room header opens a panel with
 * the rooms this browser entered. One tap switches rooms; "+ Add room" opens the
 * start page without jumping to the last room; a room without a valid token asks
 * for its password. The room menu (⋮) has no Rooms list.
 */
import type { Page, Request } from '@playwright/test';
import { PHONE, appUrl, roomAppUrl, signIn, boxOf } from './support/app';
import { expect, test } from './support/fixtures';
import { CABIN_PASSWORD, createRoomAsAdmin } from './support/steps';
import { plainTokenCookieName } from './support/room-api';

const LAST_ROOM_API = /\/api\/v1\/last-room$/;

/** Tap the room name in the header: it opens the Rooms panel. */
async function openSwitcher(page: Page) {
	await page.getByRole('button', { name: 'Switch room' }).click();
}

/** The other rooms in the Rooms panel: not "+ Add room" and not the current room (✓). */
function roomButtons(page: Page) {
	return page
		.getByRole('group', { name: 'Rooms' })
		.getByRole('button')
		.filter({ hasNotText: 'Add room' })
		.filter({ hasNotText: '✓' });
}

test('room menu switches between remembered rooms', async ({ server, openSession }) => {
	const owner = await openSession('owner', PHONE);
	const cabinSlug = await createRoomAsAdmin(owner, server, 'Cabin', CABIN_PASSWORD);
	const cabinUrl = appUrl(server, `room/${cabinSlug}`);
	const page = await openSession('phone', PHONE);

	// Only Home is entered so far: the Rooms panel has the current room and "+ Add room".
	await signIn(page, server);
	await openSwitcher(page);
	await expect(page.getByRole('group', { name: 'Rooms' })).toBeVisible();
	await expect(roomButtons(page)).toHaveCount(0);
	await expect(page.getByRole('group', { name: 'Rooms' }).getByRole('button')).toHaveText([
		'✓ Home',
		'+ Add room'
	]);
	await page.keyboard.press('Escape');

	// Entering Cabin remembers it; Home is listed from Cabin, not Cabin itself.
	await page.goto(cabinUrl);
	await page.getByLabel('Room Password').fill(CABIN_PASSWORD);
	await page.getByLabel('Room Password').press('Enter');
	await expect(page.getByRole('heading', { name: 'Cabin' })).toBeVisible();
	await openSwitcher(page);
	await expect(roomButtons(page)).toHaveText(['Home']);
	await page.getByRole('group', { name: 'Rooms' }).getByRole('button', { name: 'Home' }).click();
	await expect(page).toHaveURL(new RegExp(`/room/${server.roomSlug}$`));
	await expect(page.getByRole('heading', { name: 'Home' })).toBeVisible();

	// One tap back to Cabin.
	await openSwitcher(page);
	await expect(roomButtons(page)).toHaveText(['Cabin']);
	await page.getByRole('group', { name: 'Rooms' }).getByRole('button', { name: 'Cabin' }).click();
	await expect(page).toHaveURL(cabinUrl);
	await expect(page.getByRole('heading', { name: 'Cabin' })).toBeVisible();
});

test(
	'switching to a room without access asks for its password',
	{ tag: '@core' },
	async ({ server, openSession }) => {
		const owner = await openSession('owner', PHONE);
		const cabinSlug = await createRoomAsAdmin(owner, server, 'Cabin', CABIN_PASSWORD);
		const page = await openSession('phone', PHONE);
		await signIn(page, server);
		await page.goto(appUrl(server, `room/${cabinSlug}`));
		await page.getByLabel('Room Password').fill(CABIN_PASSWORD);
		await page.getByLabel('Room Password').press('Enter');
		await expect(page.getByRole('heading', { name: 'Cabin' })).toBeVisible();

		// Drop Cabin's token (keep the Rooms cookie and Home's sign-in).
		const tokenName = plainTokenCookieName(cabinSlug);
		const kept = (await page.context().cookies()).filter((cookie) => cookie.name !== tokenName);
		await page.context().clearCookies();
		await page.context().addCookies(kept);

		await page.goto(roomAppUrl(server));
		await expect(page.getByRole('heading', { name: 'Home' })).toBeVisible();
		await openSwitcher(page);
		await page.getByRole('group', { name: 'Rooms' }).getByRole('button', { name: 'Cabin' }).click();
		await expect(page.getByLabel('Room Password')).toBeVisible();
		await page.getByLabel('Room Password').fill(CABIN_PASSWORD);
		await page.getByLabel('Room Password').press('Enter');
		await expect(page.getByRole('heading', { name: 'Cabin' })).toBeVisible();
	}
);

test('logging out of a room removes it from the list', async ({ server, openSession }) => {
	const owner = await openSession('owner', PHONE);
	const cabinSlug = await createRoomAsAdmin(owner, server, 'Cabin', CABIN_PASSWORD);
	const page = await openSession('phone', PHONE);
	await signIn(page, server);
	await page.goto(appUrl(server, `room/${cabinSlug}`));
	await page.getByLabel('Room Password').fill(CABIN_PASSWORD);
	await page.getByLabel('Room Password').press('Enter');
	await expect(page.getByRole('heading', { name: 'Cabin' })).toBeVisible();

	await page.getByRole('button', { name: 'Room menu' }).click();
	await page.getByRole('button', { name: 'Log out' }).click();
	await expect(page.getByLabel('Room Password')).toBeVisible();

	await page.goto(roomAppUrl(server));
	await expect(page.getByRole('heading', { name: 'Home' })).toBeVisible();
	await page.getByRole('button', { name: 'Room menu' }).click();
	await expect(page.getByRole('button', { name: 'Share Room' })).toBeVisible();
	await page.keyboard.press('Escape');
	await openSwitcher(page);
	await expect(roomButtons(page)).toHaveCount(0);
});

test('add room opens the start page and both rooms link to each other', async ({
	server,
	openSession
}) => {
	const owner = await openSession('owner', PHONE);
	const cabinSlug = await createRoomAsAdmin(owner, server, 'Cabin', CABIN_PASSWORD);
	const page = await openSession('phone', PHONE);
	// Home is the last room.
	await signIn(page, server);

	// "+ Add room" opens the start page. It makes no last-room request, so it
	// does not jump back to Home; Home stays signed in.
	const lastRoomRequests: string[] = [];

	function record(request: Request) {
		if (LAST_ROOM_API.test(request.url())) {
			lastRoomRequests.push(request.url());
		}
	}

	page.on('request', record);
	await openSwitcher(page);
	await page
		.getByRole('group', { name: 'Rooms' })
		.getByRole('button', { name: '+ Add room' })
		.click();
	await expect(page).toHaveURL(/\/\?add$/);
	await expect(page.getByRole('heading', { name: 'Add a room' })).toBeVisible();
	expect(lastRoomRequests).toEqual([]);

	// Admin is a small link under the room form, not the main button.
	const openButton = page.getByRole('button', { name: 'Open Room' });
	const adminButton = page.getByRole('button', { name: 'Admin' });
	await expect(adminButton).toBeVisible();
	expect((await boxOf(adminButton)).y).toBeGreaterThan((await boxOf(openButton)).y);

	// A second room, entered by its code, asks for its password, then opens.
	await page.getByLabel('Room link or code').fill(cabinSlug);
	await page.getByRole('button', { name: 'Open Room' }).click();
	await page.getByLabel('Room Password').fill(CABIN_PASSWORD);
	await page.getByLabel('Room Password').press('Enter');
	await expect(page.getByRole('heading', { name: 'Cabin' })).toBeVisible();

	// Each room lists the other one.
	await openSwitcher(page);
	await expect(roomButtons(page)).toHaveText(['Home']);
	await page.getByRole('group', { name: 'Rooms' }).getByRole('button', { name: 'Home' }).click();
	await expect(page.getByRole('heading', { name: 'Home' })).toBeVisible();
	await openSwitcher(page);
	await expect(roomButtons(page)).toHaveText(['Cabin']);
	await page.keyboard.press('Escape');

	// A normal visit to / still jumps to the last room. Switching rooms does
	// not count as signing in, so that is Cabin, the room that was signed in to last.
	await page.goto(appUrl(server));
	await expect(page).toHaveURL(new RegExp(`/room/${cabinSlug}$`));
	await expect(page.getByRole('heading', { name: 'Cabin' })).toBeVisible();
});

test('room menu has no rooms and the switcher shows the current room', async ({
	server,
	openSession
}) => {
	const page = await openSession('phone', PHONE);
	// Only Home is entered.
	await signIn(page, server);

	// The ⋮ menu keeps its own entries and has no Rooms list.
	await page.getByRole('button', { name: 'Room menu' }).click();
	await expect(page.getByRole('button', { name: 'Share Room' })).toBeVisible();
	await expect(page.getByRole('group', { name: 'Rooms' })).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'Add room' })).toHaveCount(0);
	await page.keyboard.press('Escape');

	// The room name opens the panel: the current room has a check and closes it.
	await expect(page.getByRole('heading', { name: 'Home' })).toBeVisible();
	await openSwitcher(page);
	const current = page.getByRole('group', { name: 'Rooms' }).getByRole('button', { name: 'Home' });
	await expect(current).toContainText('✓');
	await expect(current).toHaveAttribute('aria-current', 'true');
	await current.click();
	await expect(page.getByRole('group', { name: 'Rooms' })).toBeHidden();
	await expect(page).toHaveURL(new RegExp(`/room/${server.roomSlug}$`));

	// The small "admin" link at the foot of the panel opens the admin page.
	await openSwitcher(page);
	await page.getByRole('button', { name: 'admin', exact: true }).click();
	await expect(page).toHaveURL(/\/admin$/);
});

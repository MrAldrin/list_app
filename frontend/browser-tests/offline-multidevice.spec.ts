/**
 * Two devices, one list, offline: the merge and conflict rules R1-R7.
 *
 * docs/background/offline-editing-details.md, "Conflict rules". Each browser context is its own
 * device, so each one can be offline on its own. Offline is simulated by failing
 * every API call (`goOffline`). The rules that a single device does not hit
 * (revoked access, a list rename, storage loss, a new version) are covered here
 * too, on one device.
 */
import { isDeepStrictEqual } from 'node:util';
import type { Page, Route } from '@playwright/test';
import {
	NO_WORKER,
	SLOW,
	addItem,
	addListTag,
	apiSignIn,
	createList,
	dismissToasts,
	goOffline,
	goOnline,
	itemNames,
	memberWithList,
	roomAppUrl,
	savedNotice,
	signIn,
	viewOffline,
	waitUntil
} from './support/app';
import { expect, test } from './support/fixtures';
import { API_VERSION } from './support/room-api';
import type { TestServer } from './support/server';
import { type OpenSession, pageState } from './support/sessions';

const OTHER_VERSION = String(API_VERSION + 1);

const API_ROUTES = /.*\/api\/v1\/(?!.*\/events).*/;

const OPS = /.*\/api\/v1\/rooms\/[^/]+\/ops$/;

// Deletes every database of this site, as a browser does when it clears site data.
async function clearSiteData(): Promise<void> {
	for (const { name } of await indexedDB.databases()) {
		await new Promise<void>((resolve, reject) => {
			const request = indexedDB.deleteDatabase(name!);
			request.onsuccess = () => resolve();
			request.onerror = () => reject(request.error);
		});
	}
}

function itemRow(page: Page, name: string) {
	return page.locator('ul.items > li', { has: page.getByRole('checkbox', { name: name }) });
}

function notSentMark(page: Page, name: string) {
	return itemRow(page, name).getByRole('img', { name: 'Not sent yet' });
}

function tagsOf(server: TestServer, name: string): string[] {
	const [[raw]] = server.query('SELECT active_tags FROM items WHERE name = ?', [name]);
	return JSON.parse(raw);
}

/**
 * Signed in on one list on two devices. Both have the list saved.
 *
 * Returns (first device, second device, list URL). Both are online here.
 */
async function twoDevicesOnList(
	openSession: OpenSession,
	server: TestServer,
	first: string,
	second: string,
	items = ['milk']
): Promise<[phone: Page, other: Page, url: string]> {
	const [phone, url] = await memberWithList(openSession, server, first, items);
	const other = await openSession(second, NO_WORKER);
	await apiSignIn(other, server);
	await other.goto(url);
	await expect(itemNames(other)).toHaveText(items.toSorted());
	return [phone, other, url];
}

test('both offline quantity taps both count', async ({ server, openSession }) => {
	// R1: a +1 on each device, both offline, make +2 in total.
	const [phone, other, url] = await twoDevicesOnList(openSession, server, 'r1-a', 'r1-b');
	expect(server.query("SELECT quantity FROM items WHERE name = 'milk'")).toEqual([[1]]);

	for (const page of [phone, other]) {
		await viewOffline(page, url);
		await page.getByRole('button', { name: 'Options' }).click();
		await page.getByRole('switch', { name: 'Show quantities' }).check();
		await page.getByRole('button', { name: 'Done' }).click();
		await expect(page.getByRole('button', { name: 'More milk' })).toBeEnabled();
	}
	for (const page of [phone, other]) {
		await page.getByRole('button', { name: 'More milk' }).click();
	}

	await goOnline(phone);
	await goOnline(other);
	await waitUntil(
		phone,
		() => isDeepStrictEqual(server.query("SELECT quantity FROM items WHERE name = 'milk'"), [[3]]),
		'the two +1 taps did not both reach the server',
		20_000
	);
	for (const page of [phone, other]) {
		await expect(
			page.getByRole('group', { name: 'Quantity of milk' }).getByText('3', { exact: true })
		).toBeVisible(SLOW);
		await expect(notSentMark(page, 'milk')).toHaveCount(0);
		await expect(page.getByText('was not saved')).toHaveCount(0);
	}
});

test('one device offline ticks then edits the same item', async ({ server, openSession }) => {
	// R3: the device's own tick and edit on one item are both saved, no conflict.
	const [phone, other, url] = await twoDevicesOnList(openSession, server, 'r3-a', 'r3-b');

	await viewOffline(phone, url);
	await phone.getByRole('checkbox', { name: 'milk' }).check();
	await expect(notSentMark(phone, 'milk')).toBeVisible();
	await phone.getByRole('button', { name: 'milk', exact: true }).click();
	const dialog = phone.getByRole('dialog');
	await dialog.getByLabel('Description / Notes').fill('2 litres');
	await dialog.getByRole('button', { name: 'Save' }).click();
	await expect(dialog).toHaveCount(0);

	await goOnline(phone);
	await waitUntil(
		phone,
		() =>
			isDeepStrictEqual(server.query("SELECT done, description FROM items WHERE name = 'milk'"), [
				[1, '2 litres']
			]),
		'the tick and the edit did not both reach the server',
		20_000
	);
	await expect(notSentMark(phone, 'milk')).toHaveCount(0);
	await expect(phone.getByText('was not saved')).toHaveCount(0);
	// The other device stays online and gets both changes.
	await expect(other.getByRole('checkbox', { name: 'milk' })).toBeChecked(SLOW);
});

test('both offline add the same tag to an item once', async ({ server, openSession }) => {
	// R4: the same tag added on two devices is on the item once, no conflict.
	const [phone, url] = await memberWithList(openSession, server, 'r4-a');
	await addListTag(phone, 'Market');
	await phone.getByRole('button', { name: 'Done' }).click();
	await expect(phone.getByRole('button', { name: 'Market tag for milk' })).toBeVisible();

	const other = await openSession('r4-b', NO_WORKER);
	await apiSignIn(other, server);
	await other.goto(url);
	await expect(other.getByRole('button', { name: 'Market tag for milk' })).toBeVisible();

	for (const page of [phone, other]) {
		await viewOffline(page, url);
		await page.getByRole('button', { name: 'Market tag for milk' }).click();
		await expect(page.getByRole('button', { name: 'Market tag for milk' })).toHaveAttribute(
			'aria-pressed',
			'true'
		);
	}

	await goOnline(phone);
	await goOnline(other);
	await waitUntil(
		phone,
		() => isDeepStrictEqual(tagsOf(server, 'milk'), ['Market']),
		'the tag did not reach the server once',
		20_000
	);
	for (const page of [phone, other]) {
		await expect(notSentMark(page, 'milk')).toHaveCount(0);
		await expect(page.getByText('was not saved')).toHaveCount(0);
	}
	expect(tagsOf(server, 'milk')).toEqual(['Market']);
});

test('both offline add the same new item makes one item', async ({ server, openSession }) => {
	// R6: both add "bread" offline; B then ticks its own "bread", which lands on the one item.
	const [phone, other, url] = await twoDevicesOnList(openSession, server, 'r6-a', 'r6-b');

	await viewOffline(phone, url);
	await addItem(phone, 'bread');
	await expect(itemNames(phone)).toHaveText(['bread', 'milk']);

	await viewOffline(other, url);
	await addItem(other, 'bread');
	await other.getByRole('checkbox', { name: 'bread' }).check();
	await expect(itemNames(other)).toHaveCount(2);

	await goOnline(phone);
	await waitUntil(
		phone,
		() =>
			isDeepStrictEqual(server.query("SELECT name FROM items WHERE name = 'bread'"), [['bread']]),
		'the first bread did not reach the server',
		20_000
	);

	await goOnline(other);
	await waitUntil(
		other,
		() =>
			isDeepStrictEqual(server.query("SELECT name, done FROM items WHERE name = 'bread'"), [
				['bread', 1]
			]),
		'the tick on the second device did not land on the one bread',
		20_000
	);
	expect(server.query("SELECT count(*) FROM items WHERE name = 'bread'")).toEqual([[1]]);
	for (const page of [phone, other]) {
		await expect(itemNames(page)).toHaveCount(2, { timeout: SLOW.timeout });
		await expect(notSentMark(page, 'bread')).toHaveCount(0);
		await expect(page.getByText('was not saved')).toHaveCount(0);
	}
	await expect(phone.getByRole('checkbox', { name: 'bread' })).toBeChecked(SLOW);
});

async function roomWithTwoLists(
	openSession: OpenSession,
	server: TestServer,
	role: string
): Promise<Page> {
	const page = await openSession(role, NO_WORKER);
	await signIn(page, server);
	await createList(page, 'Groceries');
	await page.goto(roomAppUrl(server));
	await createList(page, 'Hardware');
	await page.goto(roomAppUrl(server));
	await expect(page.getByRole('button', { name: 'Rename Groceries' })).toBeVisible();
	return page;
}

async function renameList(page: Page, current: string, newName: string): Promise<void> {
	await page.getByRole('button', { name: `Rename ${current}` }).click();
	const dialog = page.getByRole('dialog');
	await dialog.getByLabel('List Name').fill(newName);
	await dialog.getByRole('button', { name: 'Save' }).click();
	await expect(page.getByRole('dialog')).toHaveCount(0);
}

test('both offline rename two lists to one name refuses the second', async ({
	server,
	openSession
}) => {
	// R7: two lists renamed to the same name, offline: one is saved, one is listed as not saved.
	const phone = await roomWithTwoLists(openSession, server, 'r7-a');
	const other = await openSession('r7-b', NO_WORKER);
	await signIn(other, server);
	await expect(other.getByRole('button', { name: 'Rename Hardware' })).toBeVisible();

	for (const [page, current] of [
		[phone, 'Groceries'],
		[other, 'Hardware']
	] as const) {
		await goOffline(page);
		// The room's live stream is cut by this navigation; WebKit reports that.
		pageState(page).expectsReloadCancel = true;
		await page.goto(roomAppUrl(server));
		await expect(savedNotice(page)).toBeVisible();
		await renameList(page, current, 'Shopping');
	}

	await goOnline(phone);
	await waitUntil(
		phone,
		() =>
			isDeepStrictEqual(server.query("SELECT name FROM lists WHERE name = 'Shopping'"), [
				['Shopping']
			]),
		'the first rename did not reach the server',
		20_000
	);
	await goOnline(other);
	await expect(other.getByText('1 change was not saved')).toBeVisible(SLOW);
	await other.getByRole('button', { name: 'Review' }).click();
	const dialog = other.getByRole('dialog');
	await expect(dialog.getByText("Rename list to 'Shopping': that name is taken.")).toBeVisible();
	await dialog.getByText('Dismiss', { exact: true }).click();
	await expect(other.getByRole('dialog')).toHaveCount(0);

	expect(server.query('SELECT name FROM lists ORDER BY name')).toEqual([
		['Hardware'],
		['Shopping']
	]);
	await expect(other.getByRole('button', { name: 'Rename Hardware' })).toBeVisible();
	await expect(phone.getByRole('button', { name: 'Rename Shopping' })).toBeVisible(SLOW);
});

test(
	'cleared site data drops waiting changes and the page still loads',
	{ tag: '@all-engines' },
	async ({ server, openSession }) => {
		// Storage loss (R11): the browser clears the site's data with a change waiting.
		const [phone, url] = await memberWithList(openSession, server, 'cleared');
		await viewOffline(phone, url);
		await phone.getByRole('checkbox', { name: 'milk' }).check();
		await expect(notSentMark(phone, 'milk')).toBeVisible();

		await phone.evaluate(clearSiteData);
		await phone.reload();
		// Nothing is saved for this device now, so the page says it cannot load.
		await expect(phone.getByText('Connect to load this list.')).toBeVisible();
		await expect(savedNotice(phone)).toHaveCount(0);
		await expect(phone.getByText('waiting to be sent')).toHaveCount(0);

		await goOnline(phone);
		await expect(itemNames(phone)).toHaveText(['bread', 'milk'], SLOW);
		await expect(phone.getByRole('checkbox', { name: 'milk' })).not.toBeChecked();
		await expect(notSentMark(phone, 'milk')).toHaveCount(0);
		// Kept: the check is that the cleared change is never sent. No UI signal
		// marks an unsent change, so this window is the only check.
		await phone.waitForTimeout(500);
		expect(server.query("SELECT done FROM items WHERE name = 'milk'")).toEqual([[0]]);
		await expect(phone.getByText('was not saved')).toHaveCount(0);
	}
);

test('waiting change survives a reload onto a new version', async ({ server, openSession }) => {
	// A new API version while a change waits: a reload keeps it, then it is sent.
	//
	// The server is not really replaced here (the build stays the same). The
	// page sees another X-Api-Version, the change is stored but not sent, the
	// page reloads with the change still stored, and after the server answers
	// with the expected version, the reload sends it.
	const page = await openSession('update-waiting', NO_WORKER);
	await signIn(page, server);
	await createList(page, 'Groceries');
	await addItem(page, 'milk');

	function answerWith(version: string) {
		return async (route: Route) => {
			const response = await route.fetch();
			await route.fulfill({
				response: response,
				headers: { ...response.headers(), 'x-api-version': version }
			});
		};
	}

	async function busyNewServer(route: Route) {
		await route.fulfill({
			status: 503,
			headers: { 'x-api-version': OTHER_VERSION, 'content-type': 'application/json' },
			body: '{"error": {"code": "unavailable", "message": "Busy"}}'
		});
	}

	await page.route(API_ROUTES, answerWith(OTHER_VERSION));
	await page.route(OPS, busyNewServer);
	await dismissToasts(page);
	await page.getByRole('checkbox', { name: 'milk' }).check();
	const notice = page.getByRole('alert').filter({ hasText: 'A new version is available' });
	await expect(notice).toContainText('1 change is saved on this phone');
	await expect(notSentMark(page, 'milk')).toBeVisible();
	expect(server.query("SELECT done FROM items WHERE name = 'milk'")).toEqual([[0]]);

	// The page reloads while the server still answers the other version.
	await page.reload();
	await expect(notice).toContainText('1 change is saved on this phone');
	await expect(notice).not.toContainText('will lose');
	// The waiting tick is still shown, and still marked as not sent.
	await expect(page.getByRole('checkbox', { name: 'milk' })).toBeChecked();
	await expect(notSentMark(page, 'milk')).toBeVisible();
	// Kept: the check is that the tick is not sent on reload. No UI signal
	// marks that, so this window is the only check.
	await page.waitForTimeout(300);
	expect(server.query("SELECT done FROM items WHERE name = 'milk'")).toEqual([[0]]);

	// The server answers the expected version again; Reload sends the change.
	await page.unroute(OPS);
	await page.unroute(API_ROUTES);
	const navigatedPromise = page.waitForNavigation();
	await notice.getByRole('button', { name: 'Reload' }).click();
	await navigatedPromise;
	await expect(page.getByRole('checkbox', { name: 'milk' })).toBeChecked(SLOW);
	await expect(notSentMark(page, 'milk')).toHaveCount(0);
	await expect(notice).toHaveCount(0);
	await waitUntil(
		page,
		() => isDeepStrictEqual(server.query("SELECT done FROM items WHERE name = 'milk'"), [[1]]),
		'the change stored before the reload was not sent',
		20_000
	);
});

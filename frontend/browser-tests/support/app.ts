/** Steps in the app's pages that several tests share. */
import { randomUUID } from 'node:crypto';
import { type BrowserContextOptions, expect, type Locator, type Page } from '@playwright/test';
import type { OpenSession } from './sessions';
import { pageState } from './sessions';
import type { TestServer } from './server';

// A phone-sized screen (iPhone 13/14 size). `isMobile` works only in Chromium.
export const PHONE = {
	viewport: { width: 390, height: 844 },
	hasTouch: true
} satisfies BrowserContextOptions;
export const DESKTOP = {
	viewport: { width: 1280, height: 900 }
} satisfies BrowserContextOptions;

export function appUrl(server: TestServer, path = ''): string {
	return `${server.url}/${path}`;
}

export function roomAppUrl(server: TestServer): string {
	return appUrl(server, `room/${server.roomSlug}`);
}

/** Open the room in the app and enter the password. */
export async function signIn(
	page: Page,
	server: TestServer,
	password = server.password
): Promise<void> {
	await page.goto(roomAppUrl(server));
	await page.getByLabel('Room Password').fill(password);
	await page.getByLabel('Room Password').press('Enter');
	await expect(page.getByRole('button', { name: 'Add New List' })).toBeVisible();
}

/**
 * Sign in to the room without the UI; the cookie lands in the page's context.
 *
 * Use it for set-up only. The sign-in page itself is tested through the UI.
 */
export async function apiSignIn(
	page: Page,
	server: TestServer,
	password = server.password
): Promise<void> {
	const response = await page
		.context()
		.request.post(`${server.url}/api/v1/rooms/${server.roomSlug}/session`, {
			data: { password },
			headers: { Origin: server.url }
		});
	expect(response.status(), await response.text()).toBe(200);
}

type OpResult = { list_uid: string; slug: string; item_uid: string; changed_seq: number };

async function apiOp(
	page: Page,
	server: TestServer,
	type: string,
	fields: Record<string, unknown>
): Promise<OpResult> {
	const response = await page
		.context()
		.request.post(`${server.url}/api/v1/rooms/${server.roomSlug}/ops`, {
			data: { op_id: randomUUID(), type, ...fields },
			headers: { Origin: server.url }
		});
	expect(response.status(), await response.text()).toBe(200);
	const answer = await response.json();
	expect(answer).toMatchObject({ status: 'applied' });
	return answer.result;
}

/**
 * Create lists and items without the UI; return the list page URLs by name.
 *
 * An item is a name, or a name with a date (YYYY-MM-DD). The page must be
 * signed in (`apiSignIn` or `signIn`). Use it for set-up only: creating a
 * list, adding an item and setting a date each keep a test through the UI.
 */
export async function apiSeed<Name extends string>(
	page: Page,
	server: TestServer,
	lists: Record<Name, (string | { name: string; date: string })[]>
): Promise<Record<Name, string>> {
	const urls: Partial<Record<Name, string>> = {};
	for (const listName in lists) {
		const created = await apiOp(page, server, 'list.create', { name: listName });
		const { list_uid } = created;
		for (const item of lists[listName]) {
			const { name, date } = typeof item === 'string' ? { name: item, date: null } : item;
			const added = await apiOp(page, server, 'item.add', { list_uid, name });
			if (date)
				await apiOp(page, server, 'item.edit', {
					list_uid,
					item_uid: added.item_uid,
					name,
					description: '',
					date,
					base_seq: added.changed_seq
				});
		}
		urls[listName] = `${roomAppUrl(server)}/list/${created.slug}`;
	}
	return urls as Record<Name, string>;
}

/** Open a list page by its URL and wait until it shows the list. */
export async function openList(page: Page, url: string, name: string): Promise<void> {
	await page.goto(url);
	await expect(page.getByRole('heading', { name })).toBeVisible();
}

/** Create a list from the room page; return the list page URL. */
export async function createList(page: Page, name: string): Promise<string> {
	await page.getByRole('button', { name: 'Add New List' }).click();
	await page.getByLabel('List name').fill(name);
	await page.getByLabel('List name').press('Enter');
	await expect(page).toHaveURL(/\/room\/[^/]+\/list\/[^/]+$/);
	await expect(page.getByRole('heading', { name })).toBeVisible();
	return page.url();
}

export async function addItem(page: Page, name: string): Promise<void> {
	const field = page.getByLabel('Add or Search');
	await field.fill(name);
	await field.press('Enter');
	await expect(field).toHaveValue('');
}

/**
 * Close every toast on the page, as a user does with its Dismiss button.
 *
 * Call this only after the test has checked the toasts it wants to see.
 * Do not call it inside `addItem`: many tests check the toast of an add.
 */
export async function dismissToasts(page: Page): Promise<void> {
	await page.evaluate(() => {
		for (const button of document.querySelectorAll<HTMLElement>(
			".toasts button[aria-label='Dismiss']"
		))
			button.click();
	});
	await expect(page.locator('.toasts .toast')).toHaveCount(0);
}

export function itemNames(page: Page): Locator {
	return page.locator('ul.items > li .name');
}

/**
 * Add a list tag from Options > Tags, then close the Tags dialog.
 *
 * Options stays open (its button is then named "Done"), as the callers expect.
 */
export async function addListTag(page: Page, tag: string): Promise<void> {
	const toggle = page.getByRole('button', { name: /^(Options|Done)$/ });
	await expect(toggle).toBeVisible();
	if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
	await page.getByRole('button', { name: 'Tags' }).click();
	const tagsDialog = page.getByRole('dialog', { name: 'Tags' });
	const field = tagsDialog.getByLabel('Add tag');
	await field.fill(tag);
	await field.press('Enter');
	await tagsDialog.getByRole('button', { name: 'Close' }).click();
}

// Offline set-up shared by the offline, conflict and due tests ---------------

// Playwright cannot intercept API calls of a worker-controlled page in WebKit,
// and the worker never handles /api, so these tests run without it.
export const NO_WORKER = {
	...PHONE,
	serviceWorkers: 'block'
} satisfies BrowserContextOptions;
const SAVED = 'Offline — changes are saved';
// Revalidation retries back off: 1 s, 2 s, 5 s, ...
export const SLOW = { timeout: 20_000 };

export function savedNotice(page: Page): Locator {
	return page.getByText(SAVED);
}

/**
 * A signed-in page on a list that has `items`.
 *
 * The data is built through the API. The page then loads the room and the
 * list online, so it has saved both before a test takes the network away.
 */
export async function memberWithList(
	openSession: OpenSession,
	server: TestServer,
	role: string,
	items = ['milk', 'bread']
): Promise<[Page, string]> {
	const page = await openSession(role, NO_WORKER);
	await apiSignIn(page, server);
	const { Groceries: url } = await apiSeed(page, server, { Groceries: items });
	await page.goto(roomAppUrl(server));
	// A tap on the link, as a user does: a second page load here would cancel
	// the room page's requests while they are in flight.
	await page.getByRole('link', { name: 'Groceries' }).click();
	await expect(page).toHaveURL(url);
	await expect(page.getByRole('heading', { name: 'Groceries' })).toBeVisible();
	await expect(itemNames(page)).toHaveText(items.toSorted());
	return [page, url];
}

const API = '**/api/v1/**';

/** Every API call fails to connect (`setOffline` breaks WebKit navigation). */
export async function goOffline(page: Page): Promise<void> {
	await page.context().route(API, (route) => route.abort());
}

/** The API works again; the browser's online event nudges the app. */
export async function goOnline(page: Page): Promise<void> {
	await page.context().unroute(API);
	await nudge(page);
}

export async function nudge(page: Page): Promise<void> {
	await page.evaluate("window.dispatchEvent(new Event('online'))");
}

/** Close the network, then open `url` from the saved view. */
export async function viewOffline(page: Page, url: string): Promise<void> {
	await goOffline(page);
	await page.goto(url);
	await expect(savedNotice(page)).toBeVisible();
	await expect(page.getByRole('button', { name: 'Add' })).toBeEnabled();
}

/**
 * Wait until the phone's storage holds `count` waiting changes.
 *
 * The notice counts a change at once; the write to IndexedDB ends about
 * 15 ms later. A reload inside that gap cancels the write. A person cannot
 * reload that fast, but a test can, so it waits here before it reloads.
 */
export async function waitForStoredChanges(page: Page, count: number): Promise<void> {
	await page.evaluate(async (count) => {
		const db = await new Promise<IDBDatabase>((resolve, reject) => {
			const request = indexedDB.open('listr-queue', 1);
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => reject(request.error);
		});
		let stored = 0;
		for (let attempt = 0; attempt < 500; attempt += 1) {
			const records = await new Promise<{ entries: unknown[] }[]>((resolve, reject) => {
				const request = db.transaction('queue').objectStore('queue').getAll();
				request.onsuccess = () => resolve(request.result);
				request.onerror = () => reject(request.error);
			});
			stored = records.reduce((sum, record) => sum + record.entries.length, 0);
			if (stored === count) break;
			await new Promise((resolve) => setTimeout(resolve, 10));
		}
		db.close();
		if (stored !== count) throw new Error(`storage holds ${stored} waiting changes, not ${count}`);
	}, count);
}

export function listLinks(page: Page): Locator {
	return page.locator('main li a');
}

export async function shareLink(page: Page): Promise<string> {
	await page.getByRole('button', { name: 'List menu' }).click();
	await page.getByRole('button', { name: 'Share List' }).click();
	const dialog = page.getByRole('dialog');
	await expect(dialog.getByRole('heading', { name: 'Share this list' })).toBeVisible();
	await expect(dialog.getByText('Anyone with this link can open this list.')).toBeVisible();
	const link = await dialog.getByRole('textbox', { name: 'Link' }).inputValue();
	expect(link).toMatch(/\/share\/[A-Za-z0-9_-]{43}$/);
	await dialog.getByRole('button', { name: 'Close' }).click();
	await expect(dialog).toHaveCount(0);
	return link;
}

/**
 * The page's live stream never connects, so it misses a share reset or a delete.
 *
 * Its next write is then sent with the old link, as from a phone that was
 * asleep while the link was reset.
 */
export async function holdLiveUpdates(page: Page): Promise<void> {
	pageState(page).liveStreamHeld = true; // the fixture does not wait for it at close
	await page.route(/\/api\/v1\/(rooms|share)\/[^/]+\/events/, () => undefined);
}

/**
 * Let the page run until `check()` is true, for state that only the test can see.
 *
 * Use it for what a route handler or the server recorded. Waits on the page
 * itself should use `expect` or `waitForFunction`.
 */
export async function waitUntil(
	page: Page,
	check: () => boolean | Promise<boolean>,
	message: string,
	timeoutMs = 10_000
): Promise<void> {
	const deadline = performance.now() + timeoutMs;
	while (!(await check())) {
		if (performance.now() >= deadline) throw new Error(message);
		await page.waitForTimeout(50);
	}
}

/**
 * Wait until the page's live stream request is in flight.
 *
 * A page opens its stream right after it loads. A full reload before that
 * cancels the request while the browser is still starting it, and WebKit
 * reports the cancel as a page error.
 */
export async function waitForLiveStream(page: Page): Promise<void> {
	await waitUntil(
		page,
		() => [...pageState(page).pending].some((request) => request.url().endsWith('/events')),
		'The live stream did not start.'
	);
}

export async function adminSignIn(page: Page, server: TestServer): Promise<void> {
	await page.getByLabel('Admin Password').fill(server.password);
	await page.getByRole('button', { name: 'Log in' }).click();
	await expect(page.getByRole('button', { name: 'Create New Room' })).toBeVisible();
}

type Box = NonNullable<Awaited<ReturnType<Locator['boundingBox']>>>;

/** The position and size of an element that must be on the screen. */
export async function boxOf(locator: Locator): Promise<Box> {
	const box = await locator.boundingBox();
	expect(box).not.toBeNull();
	return box!;
}

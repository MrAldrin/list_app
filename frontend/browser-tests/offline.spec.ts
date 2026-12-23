/** Integrated offline viewing through the installed worker and IndexedDB. */
import { isDeepStrictEqual } from 'node:util';
import type { Page } from '@playwright/test';
import {
	PHONE,
	addItem,
	addListTag,
	createList,
	dismissToasts,
	itemNames,
	listLinks,
	roomAppUrl,
	shareLink,
	signIn,
	waitForStoredChanges,
	waitUntil
} from './support/app';
import { expect, test } from './support/fixtures';

/**
 * The start page form: proves the app finished starting before a page closes.
 *
 * Closing a page mid-startup aborts its lazy route imports, which Firefox
 * reports as an unhandled "error loading dynamically imported module".
 */
function startHeading(page: Page) {
	return page.getByRole('heading', { name: 'Open your room link to continue' });
}

/** Install the real app worker, then reopen in a controlled page. */
async function controlledPage(page: Page, url: string): Promise<Page> {
	await page.goto(url);
	await expect(startHeading(page)).toBeVisible();
	await page.evaluate('navigator.serviceWorker.ready.then(() => true)');
	const capabilities = await page.evaluate(() => ({
		secureContext: isSecureContext,
		broadcastChannel: typeof BroadcastChannel === 'function'
	}));
	expect(capabilities).toEqual({ secureContext: true, broadcastChannel: true });
	// Keep the browser alive without loading the app in the replacement tab.
	const replacement = await page.context().newPage();
	await page.close();
	page = replacement;
	await page.goto(url);
	await expect(startHeading(page)).toBeVisible();
	await page.waitForFunction(
		"navigator.serviceWorker.controller?.scriptURL.endsWith('/service-worker.js')"
	);
	return page;
}

test(
	'saved room and share views edit offline except online only actions',
	{ tag: ['@all-engines', '@own-server', '@core'] },
	async ({ server, openSession }) => {
		const page = await controlledPage(await openSession('offline-member', PHONE), server.url);
		await signIn(page, server);
		const listUrl = await createList(page, 'Groceries');
		for (const name of ['apples', 'milk', 'bread']) {
			await addItem(page, name);
		}

		await addListTag(page, 'Market');
		await page.getByRole('button', { name: 'Market tag for apples' }).click();
		await page.getByRole('button', { name: 'Market tag for milk' }).click();
		const savedPromise = page.waitForResponse(
			(response) => response.request().method() === 'POST' && response.url().endsWith('/ops')
		);
		await page.getByRole('checkbox', { name: 'milk' }).check();
		await savedPromise;
		await dismissToasts(page);
		const saved2Promise = page.waitForResponse(
			(response) => response.request().method() === 'POST' && response.url().endsWith('/ops')
		);
		await page.getByRole('switch', { name: 'Hide checked-off items' }).check();
		await saved2Promise;
		await page.getByRole('button', { name: 'Done' }).click();

		const publicUrl = await shareLink(page);
		await page.goto(publicUrl);
		await expect(page.getByRole('heading', { name: 'Groceries' })).toBeVisible();
		await page.goto(listUrl);

		// A second installed device has a shell but no saved list data.
		const empty = await controlledPage(await openSession('offline-no-data', PHONE), server.url);
		await empty.goto(`${server.url}/room/unknown-room`);
		await expect(empty.getByLabel('Room Password')).toBeVisible();
		const rootOnly = await controlledPage(
			await openSession('offline-root-no-data', PHONE),
			server.url
		);

		// Simulate a dropped server connection while the member still has a live stream.
		await server.stop(false);
		await expect(page.getByText('Offline — changes are saved')).toBeVisible();
		// The notice is the only connection message, and its spaces render.
		await expect(page.getByText('Offline — changes are saved on this phone.')).toBeVisible();
		await expect(page.getByText('Could not load the latest changes')).toHaveCount(0);
		await expect(page.getByText('Reconnecting…')).toHaveCount(0);

		// Search filters the saved items; the item controls are enabled (queued).
		const field = page.getByLabel('Add or Search');
		await field.fill('milk');
		await expect(itemNames(page)).toHaveText(['milk']);
		await expect(page.getByRole('button', { name: 'Add' })).toBeEnabled();
		await expect(page.getByRole('checkbox', { name: 'milk' })).toBeEnabled();
		await expect(page.getByRole('button', { name: 'Market tag for milk' })).toBeEnabled();
		await field.fill('');
		await expect(itemNames(page)).toHaveText(['apples', 'bread']);

		await page.getByRole('button', { name: 'Options' }).click();
		await expect(page.getByRole('switch', { name: 'Hide checked-off items' })).toBeEnabled();
		await page.getByRole('button', { name: 'Tags' }).click();
		await expect(page.getByRole('button', { name: 'Delete tag Market' })).toBeEnabled();
		await page.getByRole('button', { name: 'Close' }).click();
		await expect(page.getByRole('button', { name: 'Delete apples' })).toBeEnabled();
		await page.getByRole('switch', { name: 'Show quantities' }).check();
		await page.getByRole('button', { name: 'Done' }).click();
		await field.fill('milk');
		await expect(page.getByRole('button', { name: 'More milk' })).toBeEnabled();
		await field.blur();
		await page.getByRole('button', { name: 'milk', exact: true }).click();
		const dialog = page.getByRole('dialog');
		await dialog.getByLabel('Item Name').fill('unsaved draft');
		await expect(dialog.getByRole('button', { name: 'Save' })).toBeEnabled();
		await expect(dialog.getByRole('button', { name: 'Delete Item' })).toBeEnabled();
		await expect(dialog.getByLabel('Item Name')).toHaveValue('unsaved draft');
		await dialog.getByRole('button', { name: 'Cancel' }).click();
		await field.fill('');
		const market = page.getByRole('button', { name: 'Market', exact: true });
		await market.click();
		await expect(itemNames(page)).toHaveText(['apples']);
		await market.click();
		await expect(itemNames(page)).toHaveText(['apples', 'bread']);

		// Creating a list, password and room delete need a connection; renames and
		// the list delete are queued. Local logout remains available.
		const roomPage = await page.context().newPage();
		await roomPage.goto(roomAppUrl(server));
		await expect(roomPage.getByRole('heading', { name: 'Home' })).toBeVisible();
		await expect(roomPage.getByRole('button', { name: 'Add New List' })).toBeDisabled();
		for (const name of ['Rename Groceries', 'Delete Groceries']) {
			await expect(roomPage.getByRole('button', { name: name })).toBeEnabled();
		}
		await roomPage.getByRole('button', { name: 'Room menu' }).click();
		await expect(roomPage.getByRole('button', { name: 'Rename Room' })).toBeEnabled();
		for (const name of ['Change Password', 'Delete Room']) {
			await expect(roomPage.getByRole('button', { name: name })).toBeDisabled();
		}
		await expect(roomPage.getByRole('button', { name: 'Log out' })).toBeEnabled();

		// A separate page lets the saved room hint route / back to the room.
		const memberRoot = await page.context().newPage();
		await memberRoot.goto(server.url);
		await expect(memberRoot).toHaveURL(new RegExp(`/room/${server.roomSlug}$`));
		await expect(memberRoot.getByRole('heading', { name: 'Home' })).toBeVisible();

		// Public share snapshots are separate and never restore room-member UI.
		const sharePage = await page.context().newPage();
		await sharePage.goto(publicUrl);
		await expect(sharePage.getByRole('heading', { name: 'Groceries' })).toBeVisible();
		await expect(sharePage.getByText('Offline — changes are saved')).toBeVisible();
		await expect(sharePage.getByRole('link', { name: 'Back to room' })).toHaveCount(0);
		await sharePage.getByRole('button', { name: 'List menu' }).click();
		await expect(sharePage.getByRole('button', { name: 'Share List' })).toBeDisabled();
		await expect(sharePage.getByRole('button', { name: 'Reset share link' })).toHaveCount(0);

		// Shell-only room and share URLs report Connect, not a permanent spinner.
		await empty.goto(`${server.url}/room/unknown-room`);
		await expect(empty.getByText('Connect to load this room.')).toBeVisible();
		await empty.goto(`${server.url}/share/${'x'.repeat(43)}`);
		await expect(empty.getByText('Connect to load this shared list.')).toBeVisible();
		await rootOnly.reload();
		await expect(rootOnly.getByText('Connect to load a saved room')).toBeVisible();

		expect(server.query('SELECT name FROM items ORDER BY name')).toEqual([
			['apples'],
			['bread'],
			['milk']
		]);

		// Reconnection alone is not authority; this new load revalidates session and feed.
		await server.start();
		await page.goto(`${listUrl}?reopen=after-offline`);
		await expect(page.getByRole('button', { name: 'Add' })).toBeEnabled();
		await expect(page.getByText('Offline — changes are saved')).toHaveCount(0);
	}
);

test(
	'offline logout clears room but keeps share and marker',
	{ tag: ['@own-server', '@core'] },
	async ({ server, openSession }) => {
		const page = await controlledPage(await openSession('logout-member', PHONE), server.url);
		await signIn(page, server);
		await createList(page, 'Groceries');
		await addItem(page, 'milk');
		const publicUrl = await shareLink(page);
		await page.goto(publicUrl);
		await expect(page.getByRole('link', { name: 'Back to room' })).toBeVisible();

		const peer = await page.context().newPage();
		await peer.goto(roomAppUrl(server));
		await peer.waitForFunction(
			"navigator.serviceWorker.controller?.scriptURL.endsWith('/service-worker.js')"
		);
		await expect(peer.getByRole('heading', { name: 'Home' })).toBeVisible();

		await server.stop();
		await peer.getByRole('button', { name: 'Room menu' }).click();
		await peer.getByRole('button', { name: 'Log out' }).click();
		await expect(peer.getByText(/cookie may still work/i)).toBeVisible();
		await expect(peer.getByLabel('Room Password')).toBeVisible();
		await expect(page.getByRole('link', { name: 'Back to room' })).toHaveCount(0);
		await page.getByRole('button', { name: 'List menu' }).click();
		await expect(page.getByRole('button', { name: 'Reset share link' })).toHaveCount(0);
		await expect(itemNames(page)).toHaveText(['milk']);

		await peer.reload();
		await expect(peer.getByLabel('Room Password')).toBeVisible();
		await peer.getByLabel('Room Password').fill(server.password);
		await peer.getByRole('button', { name: 'Enter' }).click();
		await expect(peer.getByRole('alert')).toContainText(/pending sign-out|sign-out state/i);
		await expect(itemNames(peer)).toHaveCount(0);

		await page.reload();
		await expect(page.getByRole('heading', { name: 'Groceries' })).toBeVisible();
		await expect(page.getByText('Offline — changes are saved')).toBeVisible();
		await expect(page.getByRole('link', { name: 'Back to room' })).toHaveCount(0);

		await server.start();
		await peer.getByLabel('Room Password').fill(server.password);
		await peer.getByRole('button', { name: 'Enter' }).click();
		await expect(peer.getByRole('heading', { name: 'Home' })).toBeVisible();
		await expect(peer.getByRole('button', { name: 'Add New List' })).toBeEnabled();
		expect(server.query('SELECT name FROM items')).toEqual([['milk']]);
	}
);

test(
	'legacy private list route opens from room snapshot offline',
	{ tag: '@own-server' },
	async ({ server, openSession }) => {
		const page = await controlledPage(
			await openSession('legacy-offline-member', PHONE),
			server.url
		);
		await signIn(page, server);
		await createList(page, 'Groceries');
		await addItem(page, 'milk');
		const listSlug = server.query("SELECT slug FROM lists WHERE name = 'Groceries'")[0][0];

		// This second browser context has the app shell but no room/list snapshot.
		const empty = await controlledPage(
			await openSession('legacy-offline-empty', PHONE),
			server.url
		);
		await server.stop();

		await page.goto(`${server.url}/list/${listSlug}`);
		await expect(page.getByRole('heading', { name: 'Groceries' })).toBeVisible();
		await expect(page.getByText('Offline — changes are saved')).toBeVisible();
		await expect(itemNames(page)).toHaveText(['milk']);
		// Kept: nothing on the page shows that the local copy is written, so this
		// is a short fixed pause before the server stops.
		await page.waitForTimeout(250);

		await empty.goto(`${server.url}/list/${listSlug}`);
		await expect(empty.getByText('Connect to open this saved list')).toBeVisible();
	}
);

// Records whether the offline notice was ever put on the page, even briefly.
const NOTICE_RECORDER = `
(() => {
    window.__offlineNoticeSeen = false;
    const check = () => {
        if (document.querySelector('.saved-notice')) window.__offlineNoticeSeen = true;
    };
    new MutationObserver(check).observe(document, { childList: true, subtree: true });
    check();
})();
`;

test(
	'saved view notice does not flash online',
	{ tag: '@own-server' },
	async ({ server, openSession }) => {
		// Online, opening a page never shows the offline notice, not even briefly.
		//
		// The saved view shows first, then the server answers. Showing the notice
		// in between made it flash and push the list down on every page.
		const page = await controlledPage(await openSession('online-no-flash', PHONE), server.url);
		await signIn(page, server);
		const listUrl = await createList(page, 'Groceries');
		await addItem(page, 'milk');
		await page.addInitScript(NOTICE_RECORDER);
		await page.evaluate(NOTICE_RECORDER);

		// Moving between the room and a list, a few times.
		for (let index = 0; index < 2; index += 1) {
			await page.getByRole('link', { name: 'Back to room' }).click();
			await expect(page.getByRole('button', { name: 'Add New List' })).toBeVisible();
			await dismissToasts(page);
			await listLinks(page).filter({ hasText: 'Groceries' }).click();
			await expect(itemNames(page)).toHaveText(['milk']);
			// Kept: the recorder covers the whole page life, so this window only
			// gives a late notice time to show before the flag is read.
			await page.waitForTimeout(300);
			expect(await page.evaluate('window.__offlineNoticeSeen')).toBeFalsy();
		}

		// A fresh start shows the saved view first, then the server's answer.
		for (const url of [listUrl, roomAppUrl(server)]) {
			// Wait for the server's answer (the revalidation), not a fixed 2 s.
			const savedPromise = page.waitForResponse(
				(r) => r.url().includes('/api/v1/') && r.request().method() === 'GET'
			);
			await page.goto(url);
			await savedPromise;
			await expect(page.getByText('Groceries').first()).toBeVisible();
			expect(await page.evaluate('window.__offlineNoticeSeen')).toBeFalsy();
		}

		// The saved view was there: offline, the same start shows the notice.
		await server.stop();
		await page.goto(listUrl);
		await expect(page.getByText('Offline — changes are saved')).toBeVisible();
		await expect(itemNames(page)).toHaveText(['milk']);
	}
);

test(
	'offline edits survive a reload and reach the server',
	{ tag: ['@all-engines', '@own-server', '@core'] },
	async ({ server, openSession }) => {
		const page = await controlledPage(await openSession('offline-editor', PHONE), server.url);
		await signIn(page, server);
		await createList(page, 'Groceries');
		await addItem(page, 'milk');
		await addItem(page, 'bread');

		await server.stop();
		await expect(page.getByText('Offline — changes are saved')).toBeVisible();
		await addItem(page, 'eggs');
		await page.getByRole('checkbox', { name: 'milk' }).check();
		await expect(itemNames(page)).toHaveText(['bread', 'eggs', 'milk']);
		await expect(page.getByText('2 changes waiting to be sent.')).toBeVisible();

		// A reload while still offline keeps both changes on the phone.
		await waitForStoredChanges(page, 2);
		await page.reload();
		await expect(page.getByText('Offline — 2 changes waiting to be sent.')).toBeVisible();
		await expect(itemNames(page)).toHaveText(['bread', 'eggs', 'milk']);
		await expect(page.getByRole('checkbox', { name: 'milk' })).toBeChecked();
		await expect(page.getByText('2 changes waiting to be sent.')).toBeVisible();

		// Back online: the changes are sent, and the notice goes away.
		await server.start();
		await page.evaluate("window.dispatchEvent(new Event('online'))");
		await expect(page.getByText('Offline — changes are saved')).toHaveCount(0, { timeout: 30_000 });
		const expected = [
			['bread', 0],
			['eggs', 0],
			['milk', 1]
		];
		await waitUntil(
			page,
			() => isDeepStrictEqual(server.query('SELECT name, done FROM items ORDER BY name'), expected),
			'the queued changes did not reach the server',
			20_000
		);

		// Another device, online, sees the same list.
		const peer = await openSession('offline-peer', PHONE);
		await signIn(peer, server);
		await peer.getByRole('link', { name: 'Groceries' }).click();
		await expect(itemNames(peer)).toHaveText(['bread', 'eggs', 'milk']);
		await expect(peer.getByRole('checkbox', { name: 'milk' })).toBeChecked();
	}
);

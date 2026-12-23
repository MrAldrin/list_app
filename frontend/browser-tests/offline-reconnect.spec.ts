/**
 * Reconnect, revocation and resume rules for saved views.
 *
 * Network loss is simulated by failing every API call (`goOffline`); other faults
 * use `page.route`. A second browser context plays "another device".
 */
import type { Page } from '@playwright/test';
import {
	NO_WORKER,
	SLOW,
	addItem,
	goOffline,
	goOnline,
	holdLiveUpdates,
	itemNames,
	memberWithList,
	nudge,
	savedNotice,
	shareLink,
	signIn,
	viewOffline,
	waitForStoredChanges,
	waitUntil
} from './support/app';
import { expect, test } from './support/fixtures';
import { RESET_MESSAGE, UNAVAILABLE_MESSAGE, resetLink } from './support/steps';

// A page restored from the back/forward cache.
const RESUME = {
	visibilitychange: () => {
		const set = (state: DocumentVisibilityState) => {
			Object.defineProperty(document, 'visibilityState', {
				configurable: true,
				get: () => state
			});
			document.dispatchEvent(new Event('visibilitychange'));
		};
		set('hidden');
		set('visible');
	},
	pageshow: () => {
		window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
	}
};

function countRequests(page: Page, pattern: RegExp): string[] {
	const seen: string[] = [];
	page.on('request', (r) => {
		if (pattern.test(r.url())) seen.push(r.url());
	});
	return seen;
}

test(
	'reconnect needs validation and feed then shows other devices changes',
	{ tag: ['@smoke', '@all-engines', '@core'] },
	async ({ server, openSession }) => {
		const [page, url] = await memberWithList(openSession, server, 'device-a');
		const other = await openSession('device-b', NO_WORKER);
		await signIn(other, server);
		await other.getByRole('link', { name: 'Groceries' }).click();
		await expect(itemNames(other)).toHaveText(['bread', 'milk']);

		await viewOffline(page, url);
		await expect(itemNames(page)).toHaveText(['bread', 'milk']);

		// Another device adds an item and deletes one while this one is offline.
		await addItem(other, 'eggs');
		await other.getByRole('button', { name: 'Options' }).click();
		await other.getByRole('button', { name: 'Delete bread' }).click();
		await other.getByRole('button', { name: 'Done' }).click();
		await expect(itemNames(other)).toHaveText(['eggs', 'milk']);

		// Online again, but the feed is blocked: the online signal alone does not
		// send changes. A tick made now is kept and waits for the feed.
		const blocked = countRequests(page, /\/changes/);
		const sent = countRequests(page, /\/ops$/);
		await page.route('**/api/v1/rooms/*/changes*', (route) => route.abort());
		// Wait until the aborted feed request has failed, not for a fixed time.
		const happenedPromise = page.waitForEvent('requestfailed', {
			predicate: (r) => r.url().includes('/changes'),
			...SLOW
		});
		await goOnline(page);
		await happenedPromise;
		expect(blocked).not.toEqual([]);
		await expect(savedNotice(page)).toBeVisible();
		await expect(itemNames(page)).toHaveText(['bread', 'milk']);
		await page.getByRole('checkbox', { name: 'milk' }).check();
		await expect(page.getByRole('checkbox', { name: 'milk' })).toBeChecked();
		// Kept: "no send happens" has no UI signal. The window only gives a send,
		// if one were started, time to reach the server.
		await page.waitForTimeout(500);
		expect(sent).toEqual([]);

		// Feed back: stale data is replaced, the kept tick is sent, and the notice goes.
		await page.unroute('**/api/v1/rooms/*/changes*');
		await nudge(page);
		await expect(itemNames(page)).toHaveText(['eggs', 'milk'], SLOW);
		await expect(page.getByRole('checkbox', { name: 'milk' })).toBeChecked(SLOW);
		await expect(savedNotice(page)).toHaveCount(0);
		await expect(page.getByRole('button', { name: 'Add' })).toBeEnabled();
		// The queue sends right after access is confirmed: poll for the request.
		await waitUntil(page, () => sent.length > 0, 'the kept tick was not sent');
	}
);

test(
	'revoked password clears saved room on reconnect',
	{ tag: ['@all-engines', '@core'] },
	async ({ server, openSession }) => {
		const [page, url] = await memberWithList(openSession, server, 'revoked');
		const desktop = await openSession('changer', NO_WORKER);
		await signIn(desktop, server);
		await viewOffline(page, url);

		await desktop.getByRole('button', { name: 'Room menu' }).click();
		await desktop.getByRole('button', { name: 'Change Password' }).click();
		await desktop.getByLabel('Current Password').fill(server.password);
		await desktop.getByLabel('New Password').fill('new-room-password');
		await desktop.getByRole('button', { name: 'Change' }).click();
		await expect(desktop.getByRole('heading', { name: 'Home' })).toBeVisible();

		await goOnline(page);
		await expect(page.getByLabel('Room Password')).toBeVisible(SLOW);
		await expect(page.getByText('milk')).toHaveCount(0);

		// The saved data is gone, not just hidden: offline again shows none.
		await goOffline(page);
		await page.goto(url);
		await expect(page.getByText('Connect to load this list.')).toBeVisible();
		await expect(page.getByText('milk')).toHaveCount(0);
		await expect(savedNotice(page)).toHaveCount(0);
	}
);

test(
	'reset share link clears only that saved share',
	{ tag: '@core' },
	async ({ server, openSession }) => {
		const [page, listUrl] = await memberWithList(openSession, server, 'share-viewer');
		const link = await shareLink(page);
		await page.goto(link);
		await expect(itemNames(page)).toHaveText(['bread', 'milk']);
		const other = await openSession('resetter', NO_WORKER);
		await signIn(other, server);
		await other.getByRole('link', { name: 'Groceries' }).click();

		await viewOffline(page, link);
		await expect(itemNames(page)).toHaveText(['bread', 'milk']);
		await addItem(page, 'from the old link');
		await waitForStoredChanges(page, 1);
		const sent = countRequests(page, /\/ops$/);
		const replacement = await resetLink(other);
		expect(replacement).not.toEqual(link);

		await goOnline(page);
		await expect(page.getByText(new RegExp(`${RESET_MESSAGE}|${UNAVAILABLE_MESSAGE}`))).toBeVisible(
			SLOW
		);
		await expect(page.getByText('milk')).toHaveCount(0);
		await expect(page.getByLabel('Add or Search')).toHaveCount(0);
		await expect(page.getByText("1 change can't be sent")).toBeVisible();
		for (const action of ['Sign in', 'Send changes']) {
			await expect(page.getByRole('button', { name: action, exact: true })).toHaveCount(0);
		}
		await page.getByRole('button', { name: 'Discard all' }).click();
		await waitForStoredChanges(page, 0);
		expect(sent).toEqual([]);
		expect(server.query('SELECT name FROM items ORDER BY name')).toEqual([['bread'], ['milk']]);

		// The old link's saved data is gone; the room's own saved view is separate.
		await goOffline(page);
		await page.goto(link);
		await expect(page.getByText('Connect to load this shared list.')).toBeVisible();
		await expect(page.getByText('milk')).toHaveCount(0);
		await page.goto(listUrl);
		await expect(itemNames(page)).toHaveText(['bread', 'milk']);
	}
);

for (const signal of ['visibilitychange', 'pageshow'] as const) {
	test(`foreground resume revalidates (${signal})`, async ({ server, openSession }) => {
		const [page] = await memberWithList(openSession, server, 'resumer');
		const other = await openSession('resume-peer', NO_WORKER);
		await signIn(other, server);
		await other.getByRole('link', { name: 'Groceries' }).click();
		// The page's live stream never answers, so only a resume can refresh it.
		await holdLiveUpdates(page);
		await page.reload();
		await expect(itemNames(page)).toHaveText(['bread', 'milk']);
		await addItem(other, 'eggs');

		const sessions = countRequests(page, /\/rooms\/[^/]+\/session$/);
		const changes = countRequests(page, /\/changes/);
		const before = [sessions.length, changes.length];
		await page.evaluate(RESUME[signal]);
		await expect(itemNames(page)).toHaveText(['bread', 'eggs', 'milk']);
		expect(sessions.length).toBeGreaterThan(before[0]);
		expect(changes.length).toBeGreaterThan(before[1]);
	});
}

test(
	'losing the network keeps the open page editable then back',
	{ tag: ['@all-engines', '@core'] },
	async ({ server, openSession }) => {
		const [page] = await memberWithList(openSession, server, 'basement');
		await expect(page.getByRole('button', { name: 'Add' })).toBeEnabled();

		await page.context().setOffline(true);
		await expect(savedNotice(page)).toBeVisible({ timeout: 12_000 });
		await expect(page.getByRole('button', { name: 'Add' })).toBeEnabled();
		await expect(page.getByRole('checkbox', { name: 'milk' })).toBeEnabled();

		await page.context().setOffline(false);
		await expect(page.getByRole('button', { name: 'Add' })).toBeEnabled(SLOW);
		await expect(page.getByRole('checkbox', { name: 'milk' })).toBeEnabled();
	}
);

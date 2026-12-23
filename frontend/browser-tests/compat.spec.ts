/** A new server version turns the page read-only and offers a reload. */
import type { Route } from '@playwright/test';
import { PHONE, addItem, createList, itemNames, signIn } from './support/app';
import { expect, test } from './support/fixtures';
import { API_VERSION } from './support/room-api';
import { waitForApiIdle } from './support/sessions';

// A version this build does not expect.
const OTHER_VERSION = String(API_VERSION + 1);

const API_ROUTES = /.*\/api\/v1\/(?!.*\/events).*/;

/** A route handler that changes the version header of API answers. */
async function answerWithVersion(version: string) {
	async function handler(route: Route) {
		const response = await route.fetch();
		await route.fulfill({
			response: response,
			headers: { ...response.headers(), 'x-api-version': version }
		});
	}

	return handler;
}

test(
	'new server version blocks writes until reload',
	{ tag: '@core' },
	async ({ server, openSession }) => {
		const page = await openSession('compat', PHONE);
		await signIn(page, server);
		await createList(page, 'Groceries');
		await addItem(page, 'milk');
		const field = page.getByLabel('Add or Search');
		const notice = page.getByRole('alert').filter({ hasText: 'A new version is available' });
		await expect(notice).toHaveCount(0);

		// A read that is still open would get the new version before the add does.
		await waitForApiIdle(page);
		// The server is replaced: its next answer names another API version.
		await page.route(API_ROUTES, await answerWithVersion(OTHER_VERSION));
		await addItem(page, 'bread');
		await expect(notice).toBeVisible();
		await expect(notice.getByRole('button', { name: 'Reload' })).toBeVisible();
		await expect(notice).not.toContainText('not saved');
		await expect(itemNames(page)).toHaveText(['bread', 'milk']);

		// The answer that carried the new version was still a real answer, so
		// its change is on the server. Further edits are disabled.
		expect(server.query('SELECT count(*) FROM items')).toEqual([[2]]);
		await expect(page.getByRole('button', { name: 'Add', exact: true })).toBeDisabled();
		await expect(page.getByRole('checkbox', { name: 'milk' })).toBeDisabled();
		const writeRequests: string[] = [];
		page.on('request', (request) => {
			if (request.method() !== 'GET' && request.url().includes('/api/v1/'))
				writeRequests.push(request.url());
		});
		await field.fill('eggs');
		await field.press('Enter');
		// Kept: a write that was started would show as a request event, which
		// Playwright delivers after press() returns. No UI state marks the ignored
		// Enter, so this window is the only signal that no write happened.
		await page.waitForTimeout(500);
		expect(writeRequests).toEqual([]);
		expect(server.query('SELECT count(*) FROM items')).toEqual([[2]]);

		// Nothing reloads by itself; the button does it, onto the matching server.
		await page.unroute(API_ROUTES);
		const navigatedPromise = page.waitForNavigation();
		await notice.getByRole('button', { name: 'Reload' }).click();
		await navigatedPromise;
		await expect(itemNames(page)).toHaveText(['bread', 'milk']);
		await expect(notice).toHaveCount(0);
		await expect(page.getByLabel('Add or Search')).toBeEnabled();
		await addItem(page, 'apples');
		await expect(itemNames(page)).toHaveText(['apples', 'bread', 'milk']);
	}
);

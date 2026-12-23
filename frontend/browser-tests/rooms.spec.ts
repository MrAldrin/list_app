/** Svelte start page, room login and the room page's lists, on a phone screen. */
import type { Route } from '@playwright/test';
import {
	PHONE,
	appUrl,
	createList,
	dismissToasts,
	listLinks,
	roomAppUrl,
	signIn,
	waitUntil
} from './support/app';
import { expect, test } from './support/fixtures';
import { API_VERSION, API_VERSION_HEADER } from './support/room-api';
import { pageState, waitForApiIdle } from './support/sessions';

test('start page last room contract', async ({ server, openSession }) => {
	const page = await openSession('phone', PHONE);
	const url = `${server.url}/api/v1/last-room`;
	const lookupPromise = page.waitForResponse(url);
	await page.goto(appUrl(server));
	const lookup = await lookupPromise;
	const response = lookup;
	expect(response.status()).toBe(200);
	expect(response.headers()['cache-control']).toBe('no-store');
	expect(response.headers()[API_VERSION_HEADER.toLowerCase()]).toEqual(String(API_VERSION));
	expect(response.headers()).not.toHaveProperty('set-cookie');
	expect(await response.json()).toEqual({ slug: null });
	await expect(
		page.getByRole('heading', { name: 'Open your room link to continue' })
	).toBeVisible();

	// The cookie is a navigation hint even when the room does not exist.
	await page
		.context()
		.addCookies([{ name: 'listapp-last-room', value: 'old-room', url: server.url }]);
	const rememberedPromise = page.waitForResponse(url);
	await page.goto(appUrl(server));
	const remembered = await rememberedPromise;
	expect(remembered.status()).toBe(200);
	expect(await remembered.json()).toEqual({ slug: 'old-room' });
	await expect(page).toHaveURL(`${server.url}/room/old-room`);
});

test(
	'start page login and remembered room',
	{ tag: ['@all-engines', '@core'] },
	async ({ server, openSession }) => {
		const page = await openSession('phone', PHONE);

		// No remembered room: the start page asks for a room link or code.
		await page.goto(appUrl(server));
		await expect(page.getByText('Open your room link to continue')).toBeVisible();
		await page.getByRole('button', { name: 'Open Room' }).click();
		await expect(page.getByText('Enter a room link or code')).toBeVisible();
		await page.getByLabel('Room link or code').fill(server.roomUrl);
		await page.getByLabel('Room link or code').press('Enter');
		await expect(page).toHaveURL(roomAppUrl(server));

		// Wrong password, then the right one.
		const password = page.getByLabel('Room Password');
		await password.fill('wrong');
		await password.press('Enter');
		await expect(page.getByRole('alert')).toHaveText('Wrong room or password.');
		await expect(password).toHaveValue('');
		await password.fill(server.password);
		await page.getByRole('button', { name: 'Enter' }).click();
		await expect(page.getByRole('heading', { name: 'Home' })).toBeVisible();
		await expect(page.getByText('No lists yet. Create your first one!')).toBeVisible();

		// The start page now goes straight to the remembered room.
		await page.goto(appUrl(server));
		await expect(page).toHaveURL(roomAppUrl(server));
		await expect(page.getByRole('heading', { name: 'Home' })).toBeVisible();

		// Log out: the password prompt comes back, also after a reload.
		await page.getByRole('button', { name: 'Room menu' }).click();
		const signOutPromise = page.waitForResponse(
			(response) =>
				response.request().method() === 'DELETE' &&
				response.url() === `${server.url}/api/v1/rooms/${server.roomSlug}/session`
		);
		await page.getByRole('button', { name: 'Log out' }).click();
		const signOut = await signOutPromise;
		expect(signOut.status()).toBe(204);
		await expect(page.getByLabel('Room Password')).toBeVisible();
		// The prompt appears before server sign-out. The app holds this lock until
		// it records the successful sign-out in storage. Reloading sooner can make
		// the next page retry the DELETE.
		await page.evaluate(
			(slug) =>
				navigator.locks.request(
					`listr:room-session:${encodeURIComponent(slug)}`,
					{ signal: AbortSignal.timeout(5_000) },
					() => {}
				),
			server.roomSlug
		);
		await page.reload();
		await expect(page.getByLabel('Room Password')).toBeVisible();
	}
);

test('room page creates renames and deletes lists', async ({ server, openSession }) => {
	const page = await openSession('phone', PHONE);
	await page.goto(roomAppUrl(server));
	await page.getByLabel('Room Password').fill(server.password);
	await page.getByLabel('Room Password').press('Enter');

	// Create opens the new list; back on the room page it is listed.
	await createList(page, 'Groceries');
	await expect(page.getByText('List created')).toBeVisible();
	await page.goBack();
	await expect(listLinks(page)).toHaveText(['Groceries']);
	await createList(page, 'apples');
	await page.goBack();

	// The same name in other letter case opens the existing list, and says so.
	await page.getByRole('button', { name: 'Add New List' }).click();
	await page.getByLabel('List name').fill('GROCERIES');
	await page.getByLabel('List name').press('Enter');
	await expect(page.getByRole('heading', { name: 'Groceries' })).toBeVisible();
	await expect(page.getByText('Opened existing list')).toBeVisible();
	await page.goBack();
	await expect(listLinks(page)).toHaveText(['apples', 'Groceries']);

	// Rename: a duplicate is refused and the dialog stays open.
	await dismissToasts(page);
	await page.getByRole('button', { name: 'Rename apples' }).click();
	await page.getByLabel('List Name').fill('groceries');
	await page.getByLabel('List Name').press('Enter');
	await expect(page.getByText("'groceries' already exists in this room")).toBeVisible();
	await page.getByLabel('List Name').fill('Bakery');
	await page.getByRole('button', { name: 'Save' }).click();
	await expect(page.getByText('Updated Bakery')).toBeVisible();
	await expect(listLinks(page)).toHaveText(['Bakery', 'Groceries']);

	// Delete asks first; Cancel keeps the list.
	await dismissToasts(page);
	await page.getByRole('button', { name: 'Delete Bakery' }).click();
	await expect(page.getByText("Delete 'Bakery' and its 0 items?")).toBeVisible();
	await page.getByRole('button', { name: 'Cancel' }).click();
	await expect(listLinks(page)).toHaveCount(2);
	await page.getByRole('button', { name: 'Delete Bakery' }).click();
	await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
	await expect(page.getByText("Deleted 'Bakery'")).toBeVisible();
	await expect(listLinks(page)).toHaveText(['Groceries']);

	expect(server.query('SELECT name FROM lists ORDER BY name')).toEqual([['Groceries']]);
});

test('logout shows the prompt before the server answers and retries', async ({
	server,
	openSession
}) => {
	const slug = server.roomSlug;
	// Playwright's WebKit ignores page.route for a page the worker controls.
	const page = await openSession('phone', { serviceWorkers: 'block', ...PHONE });
	const held: Route[] = [];
	await page.route(/\/api\/v1\/rooms\/[^/]+\/session$/, async (route) => {
		if (route.request().method() === 'DELETE' && held.length === 0) held.push(route);
		else await route.continue();
	});
	await signIn(page, server);
	await waitForApiIdle(page);

	// The DELETE is held: the prompt shows only because the local sign-out
	// marker is already stored, not because the server answered.
	await page.getByRole('button', { name: 'Room menu' }).click();
	await page.getByRole('button', { name: 'Log out' }).click();
	await expect(page.getByLabel('Room Password')).toBeVisible();
	// The DELETE goes out right after the marker.
	await waitUntil(page, () => held.length > 0, 'the DELETE was not sent', 5_000);
	expect(held.length).toBe(1);
	expect((await page.request.get(`${server.url}/api/v1/rooms/${slug}/session`)).ok()).toBe(true);

	// The server fails the DELETE. This tab does not retry by itself, so the
	// cookie still works; the pending sign-out is retried when the room opens.
	// (Reloading while the DELETE is held would make WebKit report the
	// cancelled request as a page error.)
	await held[0].fulfill({ status: 503 });
	await waitForApiIdle(page);
	await expect(page.getByLabel('Room Password')).toBeVisible();
	expect((await page.request.get(`${server.url}/api/v1/rooms/${slug}/session`)).ok()).toBe(true);
	const savedPromise = page.waitForResponse(
		(r) => r.request().method() === 'DELETE' && r.url().endsWith('/session')
	);
	await page.reload();
	await savedPromise;
	await expect(page.getByLabel('Room Password')).toBeVisible();
	await waitForApiIdle(page);
	expect((await page.request.get(`${server.url}/api/v1/rooms/${slug}/session`)).status()).toBe(401);
});

for (const serverSignsOut of [false, true] as const) {
	test(
		`reload during logout hides the room and retries (${serverSignsOut})`,
		{ tag: '@core' },
		async ({ server, openSession }) => {
			// The sign-out marker is stored before the logout DELETE, so a reload keeps the room hidden.
			//
			// not_sent: the DELETE never reaches the server, so the cookie still works.
			// delivered: the server revokes the cookie, but its answer is lost in the reload.
			const slug = server.roomSlug;
			// Playwright's WebKit ignores page.route for a page the worker controls.
			const page = await openSession('phone', { serviceWorkers: 'block', ...PHONE });
			// the reload cancels the held DELETE in WebKit
			pageState(page).expectsReloadCancel = true;
			const held: Route[] = [];

			async function holdFirstSignOut(route: Route) {
				if (route.request().method() !== 'DELETE' || held.length > 0) {
					await route.continue();
					return;
				}
				if (serverSignsOut) {
					// the server signs out; the page never gets the answer
					await route.fetch();
				}
				held.push(route);
			}

			await page.route(/\/api\/v1\/rooms\/[^/]+\/session$/, holdFirstSignOut);
			await signIn(page, server);
			await createList(page, 'Groceries');
			await page.goto(roomAppUrl(server));
			await expect(page.getByRole('link', { name: 'Groceries' })).toBeVisible();
			await waitForApiIdle(page);

			await page.getByRole('button', { name: 'Room menu' }).click();
			await page.getByRole('button', { name: 'Log out' }).click();
			await expect(page.getByLabel('Room Password')).toBeVisible();
			await waitUntil(page, () => held.length > 0, 'the sign-out DELETE was not sent', 5_000);
			const cookieStillWorks = (
				await page.request.get(`${server.url}/api/v1/rooms/${slug}/session`)
			).ok();
			expect(cookieStillWorks).not.toBe(serverSignsOut);

			const savedPromise = page.waitForResponse(
				(r) => r.request().method() === 'DELETE' && r.url().endsWith('/session')
			);
			await page.reload();
			await savedPromise;
			await expect(page.getByLabel('Room Password')).toBeVisible();
			await expect(page.getByRole('link', { name: 'Groceries' })).toHaveCount(0);
			await waitForApiIdle(page);
			expect((await page.request.get(`${server.url}/api/v1/rooms/${slug}/session`)).status()).toBe(
				401
			);
			expect(server.query('SELECT COUNT(*) FROM rooms')).toEqual([[1]]);

			await page.getByLabel('Room Password').fill(server.password);
			await page.getByLabel('Room Password').press('Enter');
			await expect(page.getByRole('link', { name: 'Groceries' })).toBeVisible();
		}
	);
}

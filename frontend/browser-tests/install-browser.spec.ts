/**
 * Svelte home-screen install: the manifest link per page and the install help.
 *
 * The room page links its room's manifest, so a new icon opens that room; every
 * other page links the default manifest, which opens the start page. Client-side
 * navigation changes the one link. See docs/home-screen-installation.md.
 */
import type { Page } from '@playwright/test';
import { PHONE, apiSignIn, appUrl, createList, roomAppUrl, signIn } from './support/app';
import { expect, test } from './support/fixtures';

const MANIFEST = 'link[rel="manifest"]';

async function absolute(page: Page, href: string): Promise<string> {
	return await page.evaluate((href) => new URL(href, location.href).href, href);
}

/** Fetch the page's one manifest the way the browser would. */
async function linkedManifest(page: Page): Promise<Record<string, string>> {
	await expect(page.locator(MANIFEST)).toHaveCount(1);
	const href = await page.locator(MANIFEST).getAttribute('href');
	const response = await page.request.get(await absolute(page, href!));
	expect(response.ok()).toBe(true);
	expect(response.headers()['content-type']).toBe('application/manifest+json');
	return await response.json();
}

async function expectManifest(page: Page, href: string): Promise<void> {
	await expect(page.locator(MANIFEST)).toHaveCount(1);
	await expect(page.locator(MANIFEST)).toHaveAttribute('href', href);
}

test('manifest follows the page', { tag: '@all-engines' }, async ({ server, openSession }) => {
	const slug = server.roomSlug;
	const page = await openSession('phone', PHONE);

	// The start page: the icon opens the start page (and so the last room).
	await page.goto(appUrl(server));
	await expectManifest(page, '/manifest.webmanifest');
	let manifest = await linkedManifest(page);
	expect(manifest.start_url).toBe('/');
	expect([manifest.id, manifest.scope, manifest.name]).toEqual(['/', '/', 'ListR']);

	// The password prompt already links the room manifest; `?admin=true` and
	// the room name never go into it.
	await page.goto(roomAppUrl(server) + '?admin=true');
	await expect(page.getByLabel('Room Password')).toBeVisible();
	await expectManifest(page, `/room-manifest/${slug}.webmanifest`);
	manifest = await linkedManifest(page);
	expect(manifest.start_url).toBe(`/room/${slug}`);
	expect(manifest.id).toBe('/');
	const text = JSON.stringify(manifest);
	expect(text).not.toContain('admin');
	expect(text).not.toContain('Home');

	// Signed in, then into a list and back, without a page load.
	await signIn(page, server);
	await expectManifest(page, `/room-manifest/${slug}.webmanifest`);
	await createList(page, 'Groceries');
	await expectManifest(page, '/manifest.webmanifest');
	await page.goBack();
	await expect(page).toHaveURL(new RegExp(`/room/${slug}$`));
	await expectManifest(page, `/room-manifest/${slug}.webmanifest`);
});

test(
	'launch urls keep room choice separate from access',
	{ tag: '@all-engines' },
	async ({ server, openSession }) => {
		const page = await openSession('phone', PHONE);
		await apiSignIn(page, server);
		await page.goto(appUrl(server, '?add'));
		await expectManifest(page, '/manifest.webmanifest');
		const startUrl = (await linkedManifest(page)).start_url;
		expect(startUrl).toBe('/');

		// The start page can route to the remembered room, but a room install
		// chooses its own room. It never redirects to the remembered room.
		await page.goto(server.url + startUrl);
		await expect(page).toHaveURL(roomAppUrl(server));
		await page.goto(appUrl(server, 'app/room/unknown-install-room?admin=true'));
		await expect(page.getByLabel('Room Password')).toBeVisible();
		await expectManifest(page, '/room-manifest/unknown-install-room.webmanifest');
		const roomStart = (await linkedManifest(page)).start_url;
		expect(roomStart).toBe('/room/unknown-install-room');
		await page.goto(server.url + roomStart);
		await expect(page).toHaveURL(server.url + roomStart);
		await expect(page.getByLabel('Room Password')).toBeVisible();
	}
);

test('room menu shows install help for this phone first', async ({ server, openSession }) => {
	const page = await openSession('phone', {
		...PHONE,
		userAgent: 'Mozilla/5.0 (Linux; Android 10; K) Chrome/159.0.0.0 Mobile Safari/537.36'
	});
	await signIn(page, server);
	await page.getByRole('button', { name: 'Room menu' }).click();
	await page.getByRole('button', { name: 'How to add to home screen' }).click();
	const dialog = page.getByRole('dialog', { name: 'Add ListR to your home screen' });
	await expect(dialog).toBeVisible();
	await expect(dialog.getByText('Not the ⋮ in ListR')).toBeVisible();
	await expect(dialog.getByText('Add to Home Screen', { exact: true })).toBeHidden();
	await dialog.getByText('iPhone or iPad (Safari)').click();
	await expect(dialog.getByText('Add to Home Screen', { exact: true })).toBeVisible();
	// Long help scrolls inside the dialog on a phone; Close is reachable.
	await dialog.getByRole('button', { name: 'Close' }).click();
	await expect(page.getByRole('dialog')).toHaveCount(0);
});

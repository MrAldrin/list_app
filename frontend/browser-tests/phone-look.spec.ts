/**
 * Phone look: screenshots of the main phone flow in WebKit, for an agent to view.
 *
 * The checks here only prove that the flow runs. The value is the screenshots in
 * `.phone-look/`: before an agent reports UI work as done, it opens them and
 * looks for blur, hidden bars, overlaps and gaps. See docs/browser-testing.md.
 */
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import {
	PHONE,
	addItem,
	adminSignIn,
	appUrl,
	createList,
	dismissToasts,
	roomAppUrl,
	signIn
} from './support/app';
import { expect, test } from './support/fixtures';
import { FRONTEND } from './support/server';

const OUT = path.resolve(FRONTEND, '../.phone-look');

// iPhone 15 size and pixel density, so text and edges look as on the phone.
const IPHONE = { ...PHONE, deviceScaleFactor: 3, isMobile: true };

async function shot(page: Page, name: string): Promise<void> {
	// let transitions settle before the picture
	await page.waitForTimeout(300);
	await page.screenshot({ path: path.join(OUT, `${name}.png`) });
}

test('phone look', { tag: '@phone-look' }, async ({ server, openSession }) => {
	mkdirSync(OUT, { recursive: true });
	for (const old of readdirSync(OUT)) if (old.endsWith('.png')) rmSync(path.join(OUT, old));
	const page = await openSession('phone', IPHONE);

	await page.goto(roomAppUrl(server));
	await expect(page.getByLabel('Room Password')).toBeVisible();
	await shot(page, '01-sign-in');

	await signIn(page, server);
	await shot(page, '02-room');

	await createList(page, 'Groceries');
	for (const name of ['milk', 'bread', 'eggs', 'coffee', 'apples', 'butter']) {
		await addItem(page, name);
	}
	await dismissToasts(page);
	await shot(page, '03-list');

	// Many rows: the top bar must stay sharp and visible after scrolling.
	for (let n = 1; n < 25; n += 1) {
		await addItem(page, `item ${n}`);
	}
	await dismissToasts(page);
	await page.getByText('item 24').scrollIntoViewIfNeeded();
	await shot(page, '04-list-scrolled');

	const field = page.getByLabel('Add or Search');
	await field.click();
	await field.fill('mi');
	await shot(page, '05-search-typing');
	await field.fill('');

	await page.goto(roomAppUrl(server));
	await page.getByRole('button', { name: 'Room menu' }).click();
	await shot(page, '06-room-menu');
	// The help shows the steps for the phone in use; the test browser names none.
	await page.evaluate(() =>
		Object.defineProperty(navigator, 'userAgent', { value: 'Android', configurable: true })
	);
	await page.getByRole('button', { name: 'How to add to home screen' }).click();
	await shot(page, '08-home-screen-help');

	await page.goto(appUrl(server, 'admin'));
	await adminSignIn(page, server);
	await page.getByRole('button', { name: 'Generate 7-day invitation' }).click();
	const invitation = await page.getByLabel('Invitation link').inputValue();
	await page.goto(invitation);
	await expect(page.getByLabel('Room name')).toBeVisible();
	await shot(page, '07-create-room');
});

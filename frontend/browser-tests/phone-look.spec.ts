/**
 * Phone look: screenshots of the main phone flow in WebKit, for an agent to view.
 *
 * The checks here only prove that the flow runs. The value is the screenshots in
 * `.phone-look/`: before an agent reports UI work as done, it opens them and
 * looks for blur, hidden bars, overlaps and gaps. See docs/browser-testing.md.
 */
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import type { BrowserContextOptions, Page } from '@playwright/test';
import {
	PHONE,
	addItem,
	apiSeed,
	apiSignIn,
	adminSignIn,
	appUrl,
	createList,
	dismissToasts,
	openList,
	roomAppUrl,
	signIn
} from './support/app';
import { expect, test } from './support/fixtures';
import { bitmap, phonePhoto } from './support/pictures';
import { FRONTEND, type TestServer } from './support/server';
import { savedOp } from './support/steps';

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

	await picturesLook(server, openSession);
});

/** Pictures in the item editor, enlarged and in the list. */
async function picturesLook(
	server: TestServer,
	openSession: (role: string, options: BrowserContextOptions) => Promise<Page>
): Promise<void> {
	// A service worker would hide the requests from `page.route`.
	const page = await openSession('pictures', { ...IPHONE, serviceWorkers: 'block' });
	await apiSignIn(page, server);
	const url = (await apiSeed(page, server, { Party: ['milk', 'bread'] })).Party;
	await openList(page, url, 'Party');
	await page.route(/link-picture/, (route) =>
		route.request().url().includes('2Fshop.test')
			? route.fulfill({ contentType: 'image/jpeg', body: phonePhoto(300, 200) })
			: route.fulfill({ status: 204 })
	);
	const openMilk = () => page.getByRole('button', { name: /^milk/ }).click();
	await openMilk();
	const dialog = page.getByRole('dialog', { name: 'Edit Item' });
	await shot(page, '08b-item-simple');
	await dialog
		.getByRole('textbox', { name: 'Description / Notes' })
		.fill('This kind: https://shop.test/milk or https://www.other-shop.test/a');
	const saved = page.waitForResponse(savedOp);
	await dialog.getByRole('button', { name: 'Save' }).click();
	await saved;
	await openMilk();
	await dialog.getByLabel('Choose pictures').setInputFiles([
		{ name: 'a.jpg', mimeType: 'image/jpeg', buffer: phonePhoto(1200, 900) },
		{ name: 'b.bmp', mimeType: 'image/bmp', buffer: bitmap(900, 600) },
		{ name: 'c.bmp', mimeType: 'image/bmp', buffer: bitmap(300, 900) }
	]);
	await expect(dialog.getByRole('list', { name: 'Pictures' }).locator('img')).toHaveCount(3);
	await shot(page, '09-item-pictures');
	await dialog.getByLabel('Date', { exact: true }).fill('2027-01-02');
	await shot(page, '10-item-date');
	await dialog.getByLabel('Due time (optional)').fill('14:00');
	await shot(page, '10b-item-time');
	// Long notes with the keyboard closed, then while writing: this engine has no
	// phone keyboard, so report one; the lower part of the picture stays empty.
	const notes = dialog.getByRole('textbox', { name: 'Description / Notes' });
	const short = await notes.inputValue();
	await notes.fill(Array.from({ length: 20 }, (_, n) => `Step ${n + 1} of the recipe`).join('\n'));
	await shot(page, '10c-notes-long');
	const keyboard = (covered: number) =>
		page.evaluate((covered) => {
			const height = document.documentElement.clientHeight - covered;
			Object.defineProperty(visualViewport!, 'height', { value: height, configurable: true });
			visualViewport!.dispatchEvent(new Event('resize'));
		}, covered);
	await keyboard(330);
	await shot(page, '10d-notes-writing');
	await keyboard(0);
	await notes.fill(short);
	await dialog.getByRole('button', { name: 'Picture 1' }).click();
	await expect(page.getByRole('img', { name: 'Enlarged' })).toBeVisible();
	await shot(page, '11-picture-enlarged');
	await page.getByRole('button', { name: 'Delete picture' }).click();
	await shot(page, '12-picture-delete');
	const question = page.getByRole('dialog', { name: 'Delete picture?' });
	await question.getByRole('button', { name: 'Cancel' }).click();
	await page.keyboard.press('Escape');
	await page.keyboard.press('Escape');
	await expect(dialog).toBeHidden();
	await page.getByRole('button', { name: /^milk/ }).scrollIntoViewIfNeeded();
	await shot(page, '13-list-with-pictures');
}

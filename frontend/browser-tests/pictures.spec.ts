/** Pictures on items: add on one phone, see on another, enlarge, delete, undo and links. */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { Locator, Page } from '@playwright/test';
import {
	PHONE,
	apiSeed,
	apiSignIn,
	dismissToasts,
	goOffline,
	goOnline,
	openList,
	shareLink
} from './support/app';
import { expect, test } from './support/fixtures';
import { bitmap, phonePhoto } from './support/pictures';
import type { TestServer } from './support/server';
import { savedOp, withoutShareSheet } from './support/steps';

const photo = (name = 'photo.jpg', width = 2400, height = 1200) => ({
	name,
	mimeType: 'image/jpeg',
	buffer: phonePhoto(width, height)
});
const small = (name: string) => ({ name, mimeType: 'image/bmp', buffer: bitmap(60, 40) });
const pictureFolder = (server: TestServer) =>
	path.join(server.database.replace(/\.db$/, '') + '-pictures', 'items');

async function openMilk(page: Page): Promise<Locator> {
	await dismissToasts(page);
	await page.getByRole('button', { name: /^Milk/ }).click();
	return page.getByRole('dialog', { name: 'Edit Item' });
}
const pictures = (dialog: Locator) => dialog.getByRole('list', { name: 'Pictures' }).locator('img');
const naturalSize = (image: Locator) =>
	image.evaluate((node: HTMLImageElement) => [node.naturalWidth, node.naturalHeight]);
/** The color at a place in the picture, as [red, green, blue]. */
const colorAt = (image: Locator, x: number, y: number) =>
	image.evaluate(
		(node: HTMLImageElement, [left, top]) => {
			const canvas = document.createElement('canvas');
			canvas.width = node.naturalWidth;
			canvas.height = node.naturalHeight;
			const context = canvas.getContext('2d')!;
			context.drawImage(node, 0, 0);
			return [...context.getImageData(canvas.width * left, canvas.height * top, 1, 1).data].slice(
				0,
				3
			);
		},
		[x, y]
	);

test(
	'a photo is made small, turned upright and shown on every phone and share link',
	{ tag: '@all-engines' },
	async ({ server, openSession }) => {
		const page = await withoutShareSheet(await openSession('first', PHONE));
		const other = await openSession('second', PHONE);
		await apiSignIn(page, server);
		await apiSignIn(other, server);
		const url = (await apiSeed(page, server, { Groceries: ['Milk'] })).Groceries;
		await openList(page, url, 'Groceries');
		await openList(other, url, 'Groceries');

		const dialog = await openMilk(page);
		await dialog.getByRole('textbox', { name: 'Description / Notes' }).fill('Not saved yet');
		const upload = page.waitForRequest((request) => request.method() === 'PUT');
		await dialog.getByLabel('Choose pictures').setInputFiles(photo());
		expect((await upload).postDataBuffer()?.length ?? 0).toBeLessThanOrEqual(500_000);
		await expect(pictures(dialog)).toHaveCount(1);
		await expect.poll(() => naturalSize(pictures(dialog))).toEqual([800, 1600]);
		// Blue was on the left of the stored picture; turned right it is on top.
		const top = await colorAt(pictures(dialog), 0.5, 0.2);
		const bottom = await colorAt(pictures(dialog), 0.5, 0.8);
		expect(top[2]).toBeGreaterThan(top[0]);
		expect(bottom[0]).toBeGreaterThan(bottom[2]);

		// The text being typed stays, and saving it does not conflict with the picture.
		const saved = page.waitForResponse(savedOp);
		await dialog.getByRole('button', { name: 'Save' }).click();
		expect(await (await saved).json()).toMatchObject({ status: 'applied' });
		await expect(dialog).toBeHidden();

		const [file] = readdirSync(pictureFolder(server));
		const stored = readFileSync(path.join(pictureFolder(server), file));
		expect(stored.includes('SECRET-PLACE')).toBe(false);

		await expect(other.getByRole('button', { name: /Milk.*\(has pictures\)/ })).toBeVisible();
		const seen = await openMilk(other);
		await expect.poll(() => naturalSize(pictures(seen))).toEqual([800, 1600]);

		const visitor = await openSession('visitor', PHONE);
		await visitor.goto(await shareLink(page));
		const shared = await openMilk(visitor);
		await expect.poll(() => naturalSize(pictures(shared))).toEqual([800, 1600]);
		await shared.getByLabel('Choose pictures').setInputFiles(small('visitor.bmp'));
		await expect(pictures(shared)).toHaveCount(2);
		await expect(pictures(seen)).toHaveCount(2);
	}
);

test(
	'four pictures at most, enlarge, delete with a question, and undo of an item delete',
	{ tag: '@all-engines' },
	async ({ server, openSession }) => {
		const page = await openSession('phone', PHONE);
		await apiSignIn(page, server);
		await openList(
			page,
			(await apiSeed(page, server, { Groceries: ['Milk'] })).Groceries,
			'Groceries'
		);
		const dialog = await openMilk(page);
		const input = dialog.getByLabel('Choose pictures');
		await input.setInputFiles([1, 2, 3, 4, 5].map((n) => small(`${n}.bmp`)));
		await expect(page.getByText('An item can have at most 4 pictures.')).toBeVisible();
		await expect(pictures(dialog)).toHaveCount(4);
		await expect(dialog.getByRole('button', { name: 'Add picture' })).toHaveCount(0);

		await dialog.getByRole('button', { name: 'Picture 2' }).click();
		const viewer = page.getByRole('dialog', { name: 'Picture', exact: true });
		await expect(viewer.getByRole('img', { name: 'Enlarged' })).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(viewer).toHaveCount(0);
		await expect(dialog).toBeVisible();

		await dialog.getByRole('button', { name: 'Picture 2' }).click();
		await viewer.getByRole('button', { name: 'Delete picture' }).click();
		const question = page.getByRole('dialog', { name: 'Delete picture?' });
		await question.getByRole('button', { name: 'Cancel' }).click();
		await viewer.getByRole('button', { name: 'Delete picture' }).click();
		await question.getByRole('button', { name: 'Delete', exact: true }).click();
		await expect(question).toHaveCount(0);
		await expect(pictures(dialog)).toHaveCount(3);
		await expect(dialog.getByRole('button', { name: 'Add picture' })).toBeEnabled();

		await dialog.getByRole('button', { name: 'Delete Item' }).click();
		await expect(page.getByRole('button', { name: /^Milk/ })).toHaveCount(0);
		await page.getByRole('button', { name: 'Undo' }).click();
		const restored = await openMilk(page);
		await expect(pictures(restored)).toHaveCount(3);
		await expect.poll(() => naturalSize(pictures(restored).first())).toEqual([60, 40]);
	}
);

test('a file that is not a picture, a full item and no connection are explained', async ({
	server,
	openSession
}) => {
	const page = await openSession('phone', PHONE);
	await apiSignIn(page, server);
	await openList(
		page,
		(await apiSeed(page, server, { Groceries: ['Milk'] })).Groceries,
		'Groceries'
	);
	const dialog = await openMilk(page);
	const input = dialog.getByLabel('Choose pictures');
	await input.setInputFiles({ name: 'a.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('no') });
	await expect(page.getByText('This phone cannot open the picture.')).toBeVisible();

	await input.setInputFiles(small('a.bmp'));
	await expect(pictures(dialog)).toHaveCount(1);
	await page.getByRole('button', { name: 'Cancel' }).click();
	await goOffline(page);
	await page.reload();
	const offline = await openMilk(page);
	await expect(offline.getByText('Needs a connection')).toBeVisible();
	await expect(offline.getByRole('button', { name: 'Add picture' })).toBeDisabled();
	await expect(offline.getByRole('button', { name: 'Picture 1' })).toBeVisible();
	await goOnline(page);
	await expect(offline.getByRole('button', { name: 'Add picture' })).toBeEnabled();
});

test(
	'a link in the notes opens the site and shows its picture when there is one',
	{ tag: '@all-engines' },
	async ({ server, openSession }) => {
		const page = await openSession('phone', PHONE);
		await apiSignIn(page, server);
		await openList(
			page,
			(await apiSeed(page, server, { Groceries: ['Milk'] })).Groceries,
			'Groceries'
		);
		let dialog = await openMilk(page);
		// The server must refuse its own network. Its real answer for this link is "no picture".
		const own = `${server.url}/static/icons/icon-192.png`;
		await dialog
			.getByRole('textbox', { name: 'Description / Notes' })
			.fill(`Buy https://www.shop.test/milk?a=1 or ${own}`);
		// The picture is asked for only after the server has the note.
		const answers: number[] = [];
		page.on('response', (response) => {
			if (response.url().includes('link-picture')) answers.push(response.status());
		});
		const saved = page.waitForResponse(savedOp);
		await dialog.getByRole('button', { name: 'Save' }).click();
		await saved;
		await expect(dialog).toBeHidden();
		expect(answers.filter((status) => status >= 400)).toEqual([]);

		await page.route('**/link-picture?url=https*', (route) =>
			route.fulfill({ contentType: 'image/jpeg', body: phonePhoto(300, 200) })
		);
		const refused = page.waitForResponse((response) =>
			response.url().includes('link-picture?url=http%3A')
		);
		dialog = await openMilk(page);
		expect((await refused).status()).toBe(204);
		const links = dialog.getByRole('list', { name: 'Links in notes' });
		await expect(links.getByRole('link')).toHaveText(['shop.test', '127.0.0.1']);
		const first = links.getByRole('link', { name: 'shop.test' });
		await expect(first).toHaveAttribute('href', 'https://www.shop.test/milk?a=1');
		await expect(first).toHaveAttribute('rel', /noopener/);
		await expect(links.locator('img')).toHaveCount(1);
		await expect.poll(() => naturalSize(links.locator('img'))).toEqual([200, 300]);
	}
);

/** A tap must check the item the person aimed at, also when the page changes at that moment. */
import type { Page } from '@playwright/test';
import { PHONE, apiSeed, apiSignIn, openList } from './support/app';
import { expect, test } from './support/fixtures';

const NAMES = Array.from({ length: 30 }, (_, i) => `item ${i + 10}`);

const place = (page: Page, name: string) => page.getByRole('checkbox', { name }).boundingBox();

async function tapAt(page: Page, box: { x: number; y: number; width: number; height: number }) {
	await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
}

test(
	'the offline notice does not move the rows',
	{ tag: ['@all-engines', '@own-server'] },
	async ({ server, openSession }) => {
		const page = await openSession('phone', PHONE);
		await apiSignIn(page, server);
		await openList(
			page,
			(await apiSeed(page, server, { Groceries: NAMES })).Groceries,
			'Groceries'
		);
		await expect(page.getByRole('checkbox', { name: 'item 17' })).toBeEnabled();
		const before = (await place(page, 'item 17'))!;
		await server.stop(false);
		const notice = page.getByText('Offline — changes are saved on this phone.');
		await expect(notice).toBeVisible();
		expect(await place(page, 'item 17')).toEqual(before);
		// The label stays clear of the first item's checkbox.
		const label = (await notice.boundingBox())!;
		expect(label.y + label.height).toBeLessThanOrEqual((await place(page, 'item 10'))!.y);
		await page.evaluate(() => (document.documentElement.style.fontSize = '24px'));
		const large = (await notice.boundingBox())!;
		expect(large.y + large.height).toBeLessThanOrEqual((await place(page, 'item 10'))!.y);
		await page.evaluate(() => (document.documentElement.style.fontSize = ''));
		await tapAt(page, before);
		await expect(page.getByRole('checkbox', { name: 'item 17' })).toBeChecked();
		await expect(page.getByRole('checkbox', { checked: true })).toHaveCount(1);
	}
);

test(
	'a touch just after a checked row slides away does not check its neighbour',
	{ tag: ['@all-engines'] },
	async ({ server, openSession }) => {
		const page = await openSession('phone', PHONE);
		await apiSignIn(page, server);
		await openList(
			page,
			(await apiSeed(page, server, { Groceries: NAMES })).Groceries,
			'Groceries'
		);
		const aimed = (await place(page, 'item 17'))!;
		await tapAt(page, (await place(page, 'item 12'))!);
		await expect(page.getByRole('checkbox', { name: 'item 12' })).toBeChecked();
		// Tap from inside the page at the first frame after the move.
		const hit = await page.evaluate(
			({ x, y }) =>
				new Promise<string | null>((done) => {
					const order = () => document.querySelector('.items li:nth-child(3) input')!;
					const first = order();
					const watch = () => {
						if (order() === first) return requestAnimationFrame(watch);
						const target = document.elementFromPoint(x, y)!;
						target.dispatchEvent(
							new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' })
						);
						target.dispatchEvent(
							new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 })
						);
						done(target.closest('li')?.querySelector('input')?.getAttribute('aria-label') ?? null);
					};
					watch();
				}),
			{ x: aimed.x + aimed.width / 2, y: aimed.y + aimed.height / 2 }
		);
		expect(hit).not.toBeNull();
		await expect(page.getByRole('checkbox', { checked: true })).toHaveCount(1);
		// A moment later the same tap works.
		await page.waitForTimeout(400);
		await tapAt(page, (await place(page, 'item 17'))!);
		await expect(page.getByRole('checkbox', { name: 'item 17' })).toBeChecked();
	}
);

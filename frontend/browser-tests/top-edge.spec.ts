/**
 * One solid strip covers the top edge of the screen on every page.
 *
 * iOS 26 blurs the top of the screen unless a solid, full-width, fixed
 * element covers the top edge. iOS looks for that element only until the first
 * tap, so it must be the same element on every page.
 */
import { PHONE, createList, signIn, boxOf } from './support/app';
import { expect, test } from './support/fixtures';

test(
	'top edge strip stays the same element between pages',
	{ tag: '@all-engines' },
	async ({ server, openSession }) => {
		const page = await openSession('top-edge', PHONE);
		await signIn(page, server);
		const strip = page.locator('.top-edge');
		await expect(strip).toBeVisible();
		const box = await boxOf(strip);
		expect(box.y, JSON.stringify(box)).toBe(0);
		expect(box.x, JSON.stringify(box)).toBe(0);
		expect(box.width, JSON.stringify(box)).toBe(390);
		expect(box.height, JSON.stringify(box)).toBeGreaterThan(10);
		// Solid, so iOS uses its colour instead of a blur.
		const background = await strip.evaluate((el) => getComputedStyle(el).backgroundColor);
		expect(background.startsWith('rgb('), background).toBe(true);
		// Taps go through to what is below it.
		await expect(strip).toHaveCSS('pointer-events', 'none');

		// Moving to a list and back keeps the very same element.
		await strip.evaluate((el) => {
			el.dataset.marker = 'first';
		});
		await createList(page, 'Groceries');
		await expect(strip).toHaveAttribute('data-marker', 'first');
		// The list title bar starts at the top edge too, below the strip.
		const header = page.locator('header.list-top-bar');
		expect((await boxOf(header)).y).toBe(0);
		const title = page.getByRole('heading', { name: 'Groceries' });
		expect((await boxOf(title)).y).toBeGreaterThanOrEqual(0);
		await page.goBack();
		await expect(page.getByRole('button', { name: 'Add New List' })).toBeVisible();
		await expect(strip).toHaveAttribute('data-marker', 'first');
	}
);

/**
 * Svelte list page: the item sort, chosen in Options and saved in this browser.
 *
 * The sort is personal like "Show quantities": it is kept after a reload. The
 * rules (open items first, ties, dates, no time) are covered by unit tests.
 */
import type { Page } from '@playwright/test';
import { PHONE, addItem, apiSeed, apiSignIn, itemNames, openList } from './support/app';
import { expect, test } from './support/fixtures';

const NAME_Z_TO_A = 'Z–A';

/** Opens Options; returns the sort select and direction button. */
async function openOptions(page: Page) {
	await page.getByRole('button', { name: 'Options' }).click();
	return [page.getByLabel('Sort'), page.getByRole('button', { name: 'Order:' })];
}

test('sort choice is kept per browser after reload', async ({ server, openSession }) => {
	const page = await openSession('phone', PHONE);
	await apiSignIn(page, server);
	await openList(page, (await apiSeed(page, server, { Groceries: [] })).Groceries, 'Groceries');
	// Added in this order: milk is the oldest, zucchini the newest.
	await addItem(page, 'milk');
	await addItem(page, 'apple');
	await addItem(page, 'zucchini');

	// The default is name A to Z.
	await expect(itemNames(page)).toHaveText(['apple', 'milk', 'zucchini']);
	let [sortBy, order] = await openOptions(page);
	await expect(sortBy).toHaveValue('name');
	await expect(order).toHaveAttribute('aria-label', 'Order: A–Z. Reverse');

	// A new "Sort by" starts in its default order: newest first.
	await sortBy.selectOption({ label: 'Added' });
	await expect(order).toHaveAttribute('aria-label', 'Order: Newest first. Reverse');
	await expect(itemNames(page)).toHaveText(['zucchini', 'apple', 'milk']);

	// The choice is saved in this browser, so it survives a reload.
	await page.reload();
	await expect(itemNames(page)).toHaveText(['zucchini', 'apple', 'milk']);
	[sortBy, order] = await openOptions(page);
	await expect(sortBy).toHaveValue('added');
	await expect(order).toHaveAttribute('aria-label', 'Order: Newest first. Reverse');

	// Back to name, then the other direction.
	await sortBy.selectOption({ label: 'Name' });
	await expect(itemNames(page)).toHaveText(['apple', 'milk', 'zucchini']);
	await order.click();
	await expect(order).toHaveAttribute('aria-label', `Order: ${NAME_Z_TO_A}. Reverse`);
	await expect(itemNames(page)).toHaveText(['zucchini', 'milk', 'apple']);
});

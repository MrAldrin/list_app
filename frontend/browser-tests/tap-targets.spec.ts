/**
 * Tap areas are at least 44 px tall (the touch size) on the list page.
 *
 * The height is measured with hit tests, not only with the box: a small control
 * with a larger tap area (a pseudo-element) counts with that area, and a control
 * that another control covers counts less.
 */
import type { Locator } from '@playwright/test';
import { PHONE, addItem, addListTag, createList, dismissToasts, signIn } from './support/app';
import { expect, test } from './support/fixtures';

const TOUCH = 44;

// Measure the vertical hit area at points 0.5 px apart, up to 40 px from center.
// A point counts if it hits the element or one of its children.
function tapHeight(element: Element): number {
	const box = element.getBoundingClientRect();
	const x = box.left + box.width / 2;
	const middle = box.top + box.height / 2;
	const reaches = (y: number) => {
		const hit = document.elementFromPoint(x, y);
		return hit !== null && element.contains(hit);
	};
	let top = middle;
	let bottom = middle;
	while (top - 0.5 >= middle - 40 && reaches(top - 0.5)) top -= 0.5;
	while (bottom + 0.5 <= middle + 40 && reaches(bottom + 0.5)) bottom += 0.5;
	return bottom - top + 0.5;
}

async function assertTapHeight(name: string, locator: Locator): Promise<void> {
	await expect(locator.first()).toBeVisible();
	for (const element of await locator.all()) {
		await element.scrollIntoViewIfNeeded();
		const height = await element.evaluate(tapHeight);
		expect(height, `${name} is ${height} px tall, needs ${TOUCH}`).toBeGreaterThanOrEqual(TOUCH);
	}
}

test(
	'list page tap areas are 44px tall',
	{ tag: ['@all-engines', '@core'] },
	async ({ server, openSession }) => {
		const page = await openSession('phone', PHONE);
		await signIn(page, server);
		await createList(page, 'Groceries');
		for (const name of ['milk', 'bread']) {
			await addItem(page, name);
		}

		// Options: two tags, a tag on one item, quantities, hide-done with a count.
		for (const tag of ['Lidl', 'Market']) {
			await addListTag(page, tag);
		}
		await page.getByRole('button', { name: 'Lidl tag for milk' }).click();
		await dismissToasts(page);
		await page.getByRole('switch', { name: 'Show quantities' }).click();
		await page.getByRole('switch', { name: 'Hide checked-off items' }).click();
		await page.locator('.modes label', { hasText: 'After X days' }).click();
		await expect(page.locator('input.count')).toBeVisible();

		await assertTapHeight('row checkbox', page.locator('ul.items .check'));
		await assertTapHeight('item name', page.locator('ul.items .name'));
		await assertTapHeight('quantity button', page.locator('ul.items .qty button'));
		await assertTapHeight('tag letter', page.locator('ul.items .tag'));
		await assertTapHeight('item delete', page.locator('ul.items .delete'));
		await assertTapHeight('tag filter chip', page.locator('ul.chips .chip'));
		await assertTapHeight('options row', page.locator("section[aria-label='Options'] > label"));
		await assertTapHeight('hide mode', page.locator('.modes label'));
		await assertTapHeight('days field', page.locator('input.count'));
		await assertTapHeight('sort select', page.getByRole('combobox', { name: 'Sort' }));

		await assertTapHeight('sort direction', page.getByRole('button', { name: 'Order:' }));
		await assertTapHeight('tags row', page.getByRole('button', { name: 'Tags' }));

		// A check shows a toast with "Undo" and a dismiss button.
		await page.getByRole('checkbox', { name: 'milk' }).click();
		await expect(page.getByRole('button', { name: 'Undo' })).toBeVisible();
		await assertTapHeight('toast undo', page.getByRole('button', { name: 'Undo' }));
		await assertTapHeight('toast dismiss', page.getByRole('button', { name: 'Dismiss' }));
	}
);

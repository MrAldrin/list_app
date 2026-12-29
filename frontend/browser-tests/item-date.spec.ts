/** Svelte list page: the optional date on an item. */
import { PHONE, apiSeed, apiSignIn, boxOf, openList } from './support/app';
import { expect, test } from './support/fixtures';
import { savedOp } from './support/steps';

test(
	'item date is saved shown and cleared',
	{ tag: '@all-engines' },
	async ({ server, openSession }) => {
		const page = await openSession('phone', PHONE);
		await apiSignIn(page, server);
		await openList(
			page,
			(await apiSeed(page, server, { Groceries: ['milk'] })).Groceries,
			'Groceries'
		);
		const dates = page.locator('ul.items .date');
		// The row name includes its date once it has one, e.g. "milk 20 Oct".
		const milk = page.getByRole('button', { name: /^milk/ });
		const dialog = page.getByRole('dialog');

		// The time appears only after a date is chosen. A tap lands on the
		// phone's own field, which lies over the text of the button.
		await milk.click();
		const time = dialog.getByLabel('Due time (optional)');
		await expect(time).toHaveCount(0);
		await dialog.getByLabel('Date', { exact: true }).fill('2026-10-20');
		await expect(dialog.getByText('2026-10-20', { exact: true })).toBeVisible();
		await time.fill('14:00');
		await expect(dialog.getByText('14:00', { exact: true })).toBeVisible();
		for (const field of [dialog.getByLabel('Date', { exact: true }), time]) {
			expect(
				await field.evaluate((el) => {
					const box = el.getBoundingClientRect();
					const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
					return hit === el && box.width >= 44 && box.height >= 44;
				})
			).toBe(true);
		}
		// Everything stays on one row, also on a small phone.
		await page.setViewportSize({ width: 375, height: 667 });
		const tops: number[] = [];
		for (const label of ['Less', 'Clear time', 'Add picture']) {
			tops.push((await boxOf(dialog.getByRole('button', { name: label }))).y);
		}
		expect(Math.max(...tops) - Math.min(...tops)).toBeLessThan(4);
		await dialog.getByRole('button', { name: 'Clear time' }).click();
		await expect(dialog.getByText('+ Time', { exact: true })).toBeVisible();

		// Set a date: the row shows it as "20 Oct".
		await dialog.getByLabel('Date', { exact: true }).fill('2026-10-20');
		const savedPromise = page.waitForResponse(savedOp);
		await dialog.getByRole('button', { name: 'Save' }).click();
		await savedPromise;
		await expect(dialog).toBeHidden();
		await expect(dates).toHaveText('20 Oct');

		// The date is saved on the server, so it is still there after a reload.
		await page.reload();
		await expect(dates).toHaveText('20 Oct');

		// The dialog holds the date; Clear removes it and Save shows no date.
		await milk.click();
		await expect(dialog.getByLabel('Date', { exact: true })).toHaveValue('2026-10-20');
		await dialog.getByRole('button', { name: 'Clear date' }).click();
		const saved2Promise = page.waitForResponse(savedOp);
		await dialog.getByRole('button', { name: 'Save' }).click();
		await saved2Promise;
		await expect(dialog).toBeHidden();
		await expect(dates).toHaveCount(0);
	}
);

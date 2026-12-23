/** Svelte list page: the optional date on an item. */
import { PHONE, apiSeed, apiSignIn, openList } from './support/app';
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

		// Set a date: the row shows it as "20 Oct".
		await milk.click();
		await dialog.getByLabel('Date').fill('2026-10-20');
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
		await expect(dialog.getByLabel('Date')).toHaveValue('2026-10-20');
		await dialog.getByRole('button', { name: 'Clear' }).click();
		const saved2Promise = page.waitForResponse(savedOp);
		await dialog.getByRole('button', { name: 'Save' }).click();
		await saved2Promise;
		await expect(dialog).toBeHidden();
		await expect(dates).toHaveCount(0);
	}
);

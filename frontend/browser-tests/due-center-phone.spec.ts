/** Phone layout and hidden reminder entry points in the shipped due views. */
import { PHONE, addItem, apiSeed, createList, roomAppUrl, shareLink, signIn } from './support/app';
import { expect, test } from './support/fixtures';
import { waitForApiIdle } from './support/sessions';
import { BELL, days, setDate, withoutShareSheet } from './support/steps';

for (const theme of ['light', 'dark'] as const) {
	test(
		`phone bell rows and hidden settings (${theme})`,
		{ tag: '@all-engines' },
		async ({ server, openSession }) => {
			const page = await withoutShareSheet(
				await openSession('owner', { ...PHONE, colorScheme: theme })
			);
			await signIn(page, server);
			await page.getByRole('button', { name: 'Room menu' }).click();
			await expect(
				page.getByRole('button', { name: 'Personal reminders', exact: true })
			).toHaveCount(0);
			await expect(page.getByRole('button', { name: 'Personal room reminder policy' })).toHaveCount(
				0
			);
			await page.getByRole('button', { name: 'Room menu' }).click();

			await createList(page, 'Groceries');
			const name = 'Fresh milk and breakfast cereal';
			await addItem(page, name);
			await setDate(page, name, days(-1));
			await page.getByRole('button', { name: 'Options' }).click();
			await expect(page.getByRole('button', { name: 'Personal list reminders' })).toHaveCount(0);
			await page.getByRole('button', { name: 'Done', exact: true }).click();
			await page.getByRole('button', { name: /^Fresh milk/ }).click();
			const dialog = page.getByRole('dialog', { name: 'Edit Item' });
			await expect(
				dialog.getByRole('button', { name: 'Personal reminders for this item' })
			).toHaveCount(0);
			await dialog.getByLabel('Due time (optional)').fill('09:00');
			await dialog.getByRole('button', { name: 'Save', exact: true }).click();
			await expect(dialog).toBeHidden();
			await page.getByRole('button', { name: /^Fresh milk/ }).click();
			await expect(dialog.getByLabel('Due time (optional)')).toHaveValue('09:00');
			await dialog.getByRole('button', { name: 'Cancel' }).click();
			const link = await shareLink(page);
			await apiSeed(page, server, { Chores: [{ name: 'dishes', date: days(0) }] });

			// Let the list page finish fetching the live changes from the test seed.
			await waitForApiIdle(page);
			await page.goto(roomAppUrl(server));
			const bell = page.getByRole('button', { name: BELL });
			await bell.focus();
			await page.keyboard.press('Enter');
			const panel = page.getByRole('dialog', { name: 'Due items' });
			const row = panel.locator('.due-row', { hasText: name });
			await expect(row).toBeVisible();
			await expect(panel.getByRole('button', { name: /reminder (settings|policy)/i })).toHaveCount(
				0
			);
			await expect(row.locator('.where')).toHaveText('Groceries');
			await expect(row.locator('.when')).not.toBeEmpty();
			await expect(row.locator('.tag')).not.toBeEmpty();
			const geometry = await row.evaluate((row) => {
				const box = (el: Element) => el.getBoundingClientRect();
				const name = box(row.querySelector('.name')!);
				const metadata = ['.where', '.when', '.tag'].map((s) => box(row.querySelector(s)!));
				const link = box(row);
				const style = getComputedStyle(row.querySelector('.name')!);
				return {
					name: { top: name.top, bottom: name.bottom, height: name.height },
					metadata: metadata.map((r) => ({ top: r.top, right: r.right, bottom: r.bottom })),
					link: { left: link.left, right: link.right, width: link.width, height: link.height },
					lineHeight: parseFloat(style.lineHeight),
					viewport: document.documentElement.clientWidth,
					scrollWidth: document.documentElement.scrollWidth
				};
			});
			expect(geometry.name.height).toBeLessThanOrEqual(geometry.lineHeight * 1.5);
			expect(geometry.metadata.every((m) => m.top >= geometry.name.bottom - 1)).toBe(true);
			expect(
				Math.max(...geometry.metadata.map((m) => m.top)) -
					Math.min(...geometry.metadata.map((m) => m.top))
			).toBeLessThanOrEqual(2);
			expect(geometry.link.width).toBeGreaterThanOrEqual(44);
			expect(geometry.link.height).toBeGreaterThanOrEqual(44);
			expect(geometry.link.left).toBeGreaterThanOrEqual(0);
			expect(geometry.link.right).toBeLessThanOrEqual(geometry.viewport);
			expect(geometry.metadata.every((m) => m.right <= geometry.viewport)).toBe(true);
			expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.viewport);
			await page.keyboard.press('Escape');
			await expect(bell).toBeFocused();
			await bell.press('Enter');
			await row.focus();
			await page.keyboard.press('Enter');
			await expect(page.getByRole('button', { name: /^Fresh milk/ })).toBeFocused();

			const visitor = await openSession('visitor', { ...PHONE, colorScheme: theme });
			await visitor.goto(link);
			await expect(visitor.getByRole('heading', { name: 'Groceries' })).toBeVisible();
			await expect(visitor.getByRole('button', { name: 'Room menu' })).toHaveCount(0);
			const guestBell = visitor.getByRole('button', { name: BELL });
			await expect(guestBell).toHaveAccessibleName('Due items: 1 due, 1 overdue');
			await guestBell.click();
			const shared = visitor.getByRole('dialog', { name: 'Due items' });
			await expect(shared.locator('.due-row', { hasText: name })).toBeVisible();
			await expect(shared.getByRole('link', { name: /^dishes/ })).toHaveCount(0);
			await expect(shared.getByRole('button', { name: 'Whole room' })).toHaveCount(0);
			await expect(shared.getByRole('button', { name: /reminder (settings|policy)/i })).toHaveCount(
				0
			);
		}
	);
}

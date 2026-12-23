/**
 * Svelte accessibility basics: names for every control, keyboard focus.
 *
 * Contrast is checked from app.css by `frontend/src/app-colors.test.ts`.
 */
import type { Page } from '@playwright/test';
import {
	PHONE,
	addItem,
	addListTag,
	adminSignIn,
	appUrl,
	createList,
	dismissToasts,
	signIn
} from './support/app';
import { expect, test } from './support/fixtures';
import { waitForApiIdle } from './support/sessions';

// Visible buttons, links and fields without a name a screen reader can say.
function unnamedControls(): string[] {
	const text = (el: Element | null | undefined) => el?.textContent.trim();
	const named = (el: HTMLInputElement) => {
		if (el.getAttribute('aria-label')?.trim()) return true;
		const ids = el.getAttribute('aria-labelledby');
		if (ids?.split(' ').some((id) => text(document.getElementById(id)))) return true;
		if ([...(el.labels ?? [])].some((label) => text(label))) return true;
		return Boolean(text(el.closest('label')) || text(el));
	};
	const controls = 'button, a[href], input, textarea, select';
	return [...document.querySelectorAll<HTMLInputElement>(controls)]
		.filter((el) => el.type !== 'hidden' && el.checkVisibility() && el.getClientRects().length > 0)
		.filter((el) => !named(el))
		.map((el) => el.outerHTML.slice(0, 120));
}

async function expectAllNamed(page: Page): Promise<void> {
	expect(await page.evaluate(unnamedControls)).toEqual([]);
}

test('every control has a name', { tag: '@all-engines' }, async ({ server, openSession }) => {
	const page = await openSession('phone', PHONE);

	await page.goto(appUrl(server));
	await expect(page.getByLabel('Room link or code')).toBeVisible();
	await expectAllNamed(page);

	await page.goto(appUrl(server, `room/${server.roomSlug}`));
	await expect(page.getByLabel('Room Password')).toBeVisible();
	await expectAllNamed(page);

	await signIn(page, server);
	await expectAllNamed(page);

	await createList(page, 'Names');
	await addItem(page, 'milk');
	await addListTag(page, 'Shop');
	await expect(page.getByRole('button', { name: 'Shop tag for milk' })).toBeVisible();
	await dismissToasts(page);
	await page.getByRole('switch', { name: 'Show quantities' }).check();
	await page.getByRole('switch', { name: 'Hide checked-off items' }).check();
	await page.getByText('Keep last X').click();
	await expectAllNamed(page);

	await page.getByLabel('Add or Search').fill('mi');
	await expect(page.getByRole('option', { name: 'milk' })).toBeVisible();
	await expectAllNamed(page);
});

test('admin controls have names', async ({ server, openSession }) => {
	const page = await openSession('admin', PHONE);
	await page.goto(appUrl(server, 'admin'));
	await expect(page.getByLabel('Admin Password')).toBeVisible();
	await expectAllNamed(page);
	await adminSignIn(page, server);
	await expectAllNamed(page);
});

test(
	'focus returns to the opener after a dialog',
	{ tag: ['@all-engines', '@core'] },
	async ({ server, openSession }) => {
		const page = await openSession('phone', PHONE);
		await signIn(page, server);
		await createList(page, 'Focus');
		await page.goBack();

		// Saved: the page closes the dialog; the focus goes back to its button.
		const rename = page.getByRole('button', { name: 'Rename Focus' });
		// Edits stay disabled while the page revalidates access and the feed. A page
		// restored from the back/forward cache does this again, so let it finish.
		await waitForApiIdle(page);
		await expect(rename).toBeEnabled();
		await rename.focus();
		await page.keyboard.press('Enter');
		const field = page.getByLabel('List Name');
		await expect(field).toBeVisible();
		await field.fill('Focused');
		await field.press('Enter');
		await expect(field).toBeHidden();
		await expect(page.getByRole('button', { name: 'Rename Focused' })).toBeFocused();

		// Escape: the browser gives the focus back.
		await page.keyboard.press('Enter');
		await expect(page.getByLabel('List Name')).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(page.getByLabel('List Name')).toBeHidden();
		await expect(page.getByRole('button', { name: 'Rename Focused' })).toBeFocused();
	}
);

test('hide mode works with the keyboard', async ({ server, openSession }) => {
	const page = await openSession('phone', PHONE);
	await signIn(page, server);
	await createList(page, 'Keys');
	await page.getByRole('button', { name: 'Options' }).click();
	await page.getByRole('switch', { name: 'Hide checked-off items' }).check();

	const chosen = page.getByRole('radio', { checked: true });
	await chosen.focus();
	await page.keyboard.press('ArrowRight');
	await expect(page.getByRole('radio', { name: 'After X days' })).toBeChecked();
	await expect(page.getByLabel('Days before hiding')).toBeVisible();
});

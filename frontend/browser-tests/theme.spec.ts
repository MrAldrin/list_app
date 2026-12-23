/**
 * Svelte light and dark mode, and the color themes.
 *
 * Without a saved choice the page follows the phone or computer. The toggle
 * saves the choice in this browser (`listapp_theme`, the key the old pages
 * used, so a saved choice survives the switch).
 */
import type { Page } from '@playwright/test';
import { PHONE, appUrl, createList, signIn } from './support/app';
import { expect, test } from './support/fixtures';

const DARK_BACKGROUND = 'rgb(17, 20, 24)';

const LIGHT_BACKGROUND = 'rgb(244, 245, 247)';

function toggle(page: Page) {
	return page.getByRole('button', { name: 'Toggle dark mode' });
}

/** The list page has no top-bar button: dark mode is in the list menu. */
function listMenuSwitch(page: Page) {
	return page.getByRole('button', { name: 'Dark mode' });
}

async function expectTheme(page: Page, theme: string): Promise<void> {
	await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
	const background = theme === 'dark' ? DARK_BACKGROUND : LIGHT_BACKGROUND;
	await expect(page.locator('body')).toHaveCSS('background-color', background);
	const color = theme === 'dark' ? '#111418' : '#f4f5f7';
	await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', color);
}

async function saved(page: Page): Promise<string | null> {
	return await page.evaluate("localStorage.getItem('listapp_theme')");
}

test('theme follows the system until toggled', async ({ server, openSession }) => {
	const page = await openSession('phone', { ...PHONE, colorScheme: 'dark' });

	// No choice saved: the system's dark mode. The start page has no top
	// bar, so the button sits above the page.
	await page.goto(appUrl(server));
	await expect(toggle(page)).toHaveCount(1);
	await expectTheme(page, 'dark');
	expect(await saved(page)).toBeNull();

	await page.emulateMedia({ colorScheme: 'light' });
	await expectTheme(page, 'light');
	expect(await saved(page)).toBeNull();
	await page.emulateMedia({ colorScheme: 'dark' });
	await expectTheme(page, 'dark');
	expect(await saved(page)).toBeNull();

	await toggle(page).click();
	await expectTheme(page, 'light');
	expect(await saved(page)).toBe('light');

	// Room dark mode lives in its menu, with no extra header/corner button.
	await signIn(page, server);
	await expect(toggle(page)).toHaveCount(0);
	await expect(listMenuSwitch(page)).toHaveCount(0);
	await expectTheme(page, 'light');
	await page.getByRole('button', { name: 'Room menu' }).click();
	await expect(listMenuSwitch(page)).toHaveAttribute('aria-pressed', 'false');
	await listMenuSwitch(page).click();
	await expectTheme(page, 'dark');
	expect(await saved(page)).toBe('dark');
	await expect(listMenuSwitch(page)).toHaveCount(0);
	await page.getByRole('button', { name: 'Room menu' }).click();
	await expect(listMenuSwitch(page)).toHaveAttribute('aria-pressed', 'true');
	await listMenuSwitch(page).click();
	await expectTheme(page, 'light');
	expect(await saved(page)).toBe('light');
	await expect(listMenuSwitch(page)).toHaveCount(0);
	await page.reload();
	await expect(page.getByRole('button', { name: 'Add New List' })).toBeVisible();
	await expectTheme(page, 'light');

	await createList(page, 'Theme');
	// The list page's top bar has no dark mode button; the list menu has it,
	// and the layout adds no second one above the page.
	await expect(toggle(page)).toHaveCount(0);
	await expect(page.locator('header').getByRole('button', { name: 'Dark mode' })).toHaveCount(0);
	await expect(listMenuSwitch(page)).toHaveCount(0);
	await page.getByRole('button', { name: 'List menu' }).click();
	await expect(listMenuSwitch(page)).toHaveAttribute('aria-pressed', 'false');
	await listMenuSwitch(page).click();
	await expectTheme(page, 'dark');
	expect(await saved(page)).toBe('dark');
	// The menu closed itself; opened again it shows the new state.
	await expect(listMenuSwitch(page)).toHaveCount(0);
	await page.getByRole('button', { name: 'List menu' }).click();
	await expect(listMenuSwitch(page)).toHaveAttribute('aria-pressed', 'true');
	await page.keyboard.press('Escape');

	// A saved choice wins over the system.
	await page.emulateMedia({ colorScheme: 'light' });
	await expectTheme(page, 'dark');
});

test('other browsers keep their own choice', async ({ server, openSession }) => {
	const first = await openSession('first', { ...PHONE, colorScheme: 'light' });
	const second = await openSession('second', { ...PHONE, colorScheme: 'light' });
	await first.goto(appUrl(server));
	await toggle(first).click();
	await expectTheme(first, 'dark');

	await second.goto(appUrl(server));
	await expectTheme(second, 'light');
	expect(await saved(second)).toBeNull();
});

for (const [choice, background] of [
	['dark', DARK_BACKGROUND],
	['light', LIGHT_BACKGROUND]
] as const) {
	test(
		`saved theme paints before the app scripts (${choice}, ${background})`,
		{ tag: '@all-engines' },
		async ({ server, browser }) => {
			// The app's scripts are blocked: only app.html's inline script runs, so
			// the first paint already has the saved colors.
			const context = await browser.newContext({
				...PHONE,
				colorScheme: choice === 'light' ? 'dark' : 'light'
			});
			await context.addInitScript(`localStorage.setItem('listapp_theme', '${choice}')`);
			await context.route('**/*', (route) =>
				route.request().resourceType() === 'script' ? route.abort() : route.continue()
			);
			try {
				const page = await context.newPage();
				await page.goto(appUrl(server), { waitUntil: 'load' });
				expect(await page.evaluate('document.documentElement.dataset.theme')).toEqual(choice);
				expect(await page.evaluate('getComputedStyle(document.body).backgroundColor')).toEqual(
					background
				);
			} finally {
				await context.close();
			}
		}
	);
}

const NORD_LIGHT = 'rgb(236, 239, 244)';

const NORD_DARK = 'rgb(46, 52, 64)';

test('color theme is chosen in the menu and kept', async ({ server, openSession }) => {
	const page = await openSession('phone', { ...PHONE, colorScheme: 'light' });
	await signIn(page, server);
	await createList(page, 'Colors');
	await expect(page.locator('html')).toHaveAttribute('data-palette', 'classic');

	await page.getByRole('button', { name: 'List menu' }).click();
	await page.getByRole('button', { name: 'Appearance' }).click();
	const dialog = page.getByRole('dialog', { name: 'Appearance' });
	await dialog.getByRole('radio', { name: 'Nord' }).check();
	// The dialog stays open, so themes can be compared.
	await expect(dialog.getByRole('radio', { name: 'Nord' })).toBeChecked();
	await expect(dialog).toBeVisible();
	await expect(page.locator('html')).toHaveAttribute('data-palette', 'nord');
	await expect(page.locator('body')).toHaveCSS('background-color', NORD_LIGHT);
	expect(await page.evaluate("localStorage.getItem('listapp_palette')")).toBe('nord');
	await dialog.getByRole('button', { name: 'Close' }).click();
	await expect(dialog).toHaveCount(0);

	// Dark mode (its own menu entry) keeps the theme and uses its dark colors.
	await page.getByRole('button', { name: 'List menu' }).click();
	await listMenuSwitch(page).click();
	await expect(page.locator('body')).toHaveCSS('background-color', NORD_DARK);

	// A reload paints the saved theme again.
	await page.reload();
	await expect(page.locator('html')).toHaveAttribute('data-palette', 'nord');
	await expect(page.locator('body')).toHaveCSS('background-color', NORD_DARK);
	// Inline colors paint before SvelteKit finishes loading the list route.
	await expect(page.getByLabel('Add or Search')).toBeVisible();
});

/**
 * Svelte toasts stay small and inside the screen.
 *
 * At Gate A, the real iPhone showed a toast as tall as the screen. No test had
 * checked its size. These tests measure toast size on a phone with stacked
 * toasts, a long message, an open dialog and a short landscape screen.
 */
import { inflateSync } from 'node:zlib';
import type { Page } from '@playwright/test';
import {
	PHONE,
	addItem,
	apiSeed,
	apiSignIn,
	createList,
	openList,
	signIn,
	boxOf
} from './support/app';
import { expect, test } from './support/fixtures';

// One line of text with the 2rem buttons; well under two lines.
const MAX_TOAST_HEIGHT = 48;

/** The color of a one-pixel PNG screenshot. */
function pngPixel(png: Buffer): string {
	const chunks: [kind: string, content: Buffer][] = [];
	for (let offset = 8; offset < png.length;) {
		const length = png.readUInt32BE(offset);
		const kind = png.toString('latin1', offset + 4, offset + 8);
		chunks.push([kind, png.subarray(offset + 8, offset + 8 + length)]);
		offset += length + 12;
	}
	const header = chunks.find(([kind]) => kind === 'IHDR')![1];
	// 8-bit RGB or RGBA
	expect(header[8]).toBe(8);
	expect([2, 6]).toContain(header[9]);
	const compressed = chunks.filter(([kind]) => kind === 'IDAT').map(([, content]) => content);
	const data = inflateSync(Buffer.concat(compressed));
	// Byte 0 is the row filter. For the first pixel of the first row every
	// filter predicts 0, so the bytes are the color itself.
	return `rgb(${data[1]}, ${data[2]}, ${data[3]})`;
}

async function toastBoxes(page: Page): Promise<Box[]> {
	const boxes = await Promise.all((await toasts(page).all()).map((toast) => toast.boundingBox()));
	return boxes.filter((box) => box !== null);
}

type Box = Awaited<ReturnType<typeof boxOf>>;

function toasts(page: Page) {
	return page.locator('.toasts .toast');
}

/** Check that each visible toast is small and inside the screen. */
async function expectSmallAndOnScreen(page: Page): Promise<void> {
	await expect(toasts(page).first()).toBeVisible();
	const viewport = page.viewportSize()!;
	const boxes = await toastBoxes(page);
	expect(boxes.length).toBeGreaterThanOrEqual(1);
	expect(boxes.length).toBeLessThanOrEqual(2);
	for (const box of boxes) {
		expect(box.height, JSON.stringify(box)).toBeLessThanOrEqual(MAX_TOAST_HEIGHT);
		expect(box.x, JSON.stringify(box)).toBeGreaterThanOrEqual(0);
		expect(box.y, JSON.stringify(box)).toBeGreaterThanOrEqual(0);
		expect(box.x + box.width, JSON.stringify(box)).toBeLessThanOrEqual(viewport.width);
		expect(box.y + box.height, JSON.stringify(box)).toBeLessThanOrEqual(viewport.height);
	}
	// Stacked toasts stay together. The area is no taller than the stack.
	const area = await boxOf(page.locator('.toasts'));
	const top = Math.min(...boxes.map((box) => box.y));
	const bottom = Math.max(...boxes.map((box) => box.y + box.height));
	expect(area.height, JSON.stringify([area, boxes])).toBeLessThanOrEqual(bottom - top + 1);
	const bar = await boxOf(page.locator('.bottom-bar'));
	expect(Math.abs(bar.y - bottom - 8), JSON.stringify([bottom, bar])).toBeLessThanOrEqual(1);
	const header = await page.locator('header').first().boundingBox();
	if (header && (await page.locator('dialog[open]').count()) === 0) {
		expect(top, JSON.stringify([top, header])).toBeGreaterThanOrEqual(header.y + header.height);
	}
}

test(
	'toasts are small and inside the screen',
	{ tag: '@all-engines' },
	async ({ server, openSession }) => {
		const page = await openSession('phone', PHONE);
		await signIn(page, server);
		await createList(page, 'Groceries');
		await expect(page.getByText('List created')).toBeVisible();
		await expectSmallAndOnScreen(page);
		await expect(page.getByText('Share List', { exact: true })).toBeEnabled();

		// A long message stays on one line and ends in "…".
		const longName = 'very long item name '.repeat(12);
		await addItem(page, longName);
		const message = toasts(page).filter({ hasText: 'Added very long' }).locator('span');
		await expect(message).toBeVisible();
		expect(await message.evaluate((span) => span.scrollWidth > span.clientWidth)).toBe(true);
		await expectSmallAndOnScreen(page);

		// At most two toasts stack at the bottom; a third pushes out the oldest.
		await addItem(page, 'milk');
		await addItem(page, 'bread');
		await addItem(page, 'apples');
		await expect(toasts(page).locator('span')).toHaveText(['Added bread', 'Added apples']);
		await expectSmallAndOnScreen(page);

		// Above an open dialog (the toast area joins the browser's top layer).
		await expect(toasts(page)).toHaveCount(0);
		await page.getByRole('button', { name: 'milk', exact: true }).click();
		const dialog = page.getByRole('dialog');
		await dialog.getByLabel('Item Name').fill('bread');
		await dialog.getByRole('button', { name: 'Save' }).click();
		await expect(page.getByText("'bread' already exists")).toBeVisible();
		await expect(dialog).toBeVisible();
		await expectSmallAndOnScreen(page);
		// A modal dialog makes the rest of the page inert, so the browser's hit
		// test never finds the toast. Compare a painted pixel with its color.
		const toast = toasts(page).first();
		const box = await boxOf(toast);
		const color = await toast.evaluate((element) => getComputedStyle(element).backgroundColor);
		const pixel = await page.screenshot({
			clip: { x: box.x + 4, y: box.y + box.height / 2, width: 1, height: 1 }
		});
		expect(pngPixel(pixel), 'The toast must be painted above the open dialog').toBe(color);
		await page.keyboard.press('Escape');
		await expect(dialog).toBeHidden();

		// A short, wide screen (a phone on its side).
		await page.setViewportSize({ width: 844, height: 390 });
		await addItem(page, 'eggs');
		await expectSmallAndOnScreen(page);
	}
);

for (const [width, height, pan, keyboard] of [
	[390, 844, 38, 440],
	[844, 390, 20, 140]
] as const) {
	test(
		`toasts stay inside visual viewport while typing (${width}, ${height}, ${pan}, ${keyboard})`,
		{ tag: '@all-engines' },
		async ({ server, openSession }) => {
			const page = await openSession('phone', {
				viewport: { width: width, height: height },
				hasTouch: true
			});
			// The test drivers cannot open the OS keyboard. Simulate its viewport
			// reports, including a positive offsetTop when the browser pans to focus.
			await page.addInitScript(`(() => {
        const viewport = Object.assign(new EventTarget(), { offsetTop: ${pan}, covered: ${keyboard} });
        Object.defineProperty(viewport, 'height', {
            get: () => window.innerHeight - viewport.offsetTop - viewport.covered
        });
        Object.defineProperty(window, 'visualViewport', { value: viewport });
    })();`);
			// This test checks where the toasts are, not how long they stay. A toast
			// goes after 2.5 s, which a busy machine needs for these steps.
			await page.addInitScript(() => {
				const start = window.setTimeout.bind(window);
				window.setTimeout = ((run: () => void, wait?: number) =>
					start(run, wait === 2_500 ? 60_000 : wait)) as typeof window.setTimeout;
			});
			await apiSignIn(page, server);
			const names = ['almond', 'apple', 'apricot', 'avocado', 'bread', 'milk'];
			const url = (await apiSeed(page, server, { Groceries: names })).Groceries;
			await openList(page, url, 'Groceries');
			const bar = page.locator('.bottom-bar');
			const field = page.getByRole('combobox', { name: 'Add or Search' });
			const suggestions = page.getByRole('listbox', { name: 'Suggestions' });
			const area = page.locator('.toasts');

			async function expectAbove(anchor: string): Promise<void> {
				await page.waitForFunction((anchor) => {
					const target = document.querySelector(anchor)?.getBoundingClientRect();
					const area = document.querySelector('.toasts:popover-open')?.getBoundingClientRect();
					return target && area && Math.abs(target.top - area.bottom - 8) <= 1;
				}, anchor);
				const bounds = await area.evaluate((el) => {
					const { top, bottom } = el.getBoundingClientRect();
					return {
						top,
						bottom,
						viewportTop: visualViewport!.offsetTop,
						viewportBottom: visualViewport!.offsetTop + visualViewport!.height
					};
				});
				expect(bounds.viewportTop, JSON.stringify(bounds)).toBeLessThanOrEqual(bounds.top);
				expect(bounds.bottom, JSON.stringify(bounds)).toBeLessThanOrEqual(bounds.viewportBottom);
			}

			await addItem(page, 'eggs');
			await addItem(page, 'corn');
			await expect(toasts(page).locator('span')).toHaveText(['Added eggs', 'Added corn']);
			await expect(field).toBeFocused();
			await expect(bar).toHaveCSS('bottom', `${keyboard}px`);
			await expectAbove('.bottom-bar');

			// The stack rises as suggestions open and grow. In landscape the popup
			// must scroll rather than pushing any toast outside the visible area.
			await field.fill('apric');
			await expect(suggestions.getByRole('option')).toHaveCount(1);
			await expectAbove('.suggestions');
			await field.fill('a');
			await expect(suggestions.getByRole('option')).toHaveCount(5);
			await expectAbove('.suggestions');
			await expect(toasts(page)).toHaveCount(2);
			expect(await suggestions.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);

			if (width > height) {
				// If only the bar and two toasts fit, the popup must not lift them.
				await page.evaluate(() => {
					const bar = document.querySelector<HTMLElement>('.bottom-bar')!;
					const stack = document.querySelector<HTMLElement>('.toasts')!;
					const visibleHeight = bar.offsetHeight + stack.offsetHeight + 8 + 2;
					Object.assign(visualViewport!, {
						covered: innerHeight - visualViewport!.offsetTop - visibleHeight
					});
					visualViewport!.dispatchEvent(new Event('resize'));
				});
				await expect(field).toHaveAttribute('aria-expanded', 'false');
				await expect(suggestions).toBeHidden();
				await expectAbove('.bottom-bar');
				await expect(toasts(page)).toHaveCount(2);

				// With less room, only the newest toast fits. With even less, the
				// bar keeps its place and neither toast covers the add controls.
				const newest = await boxOf(toasts(page).last());
				const visibleToasts = toasts(page).filter({ visible: true });

				async function setToastRoom(room: number): Promise<void> {
					await page.evaluate((room) => {
						const bar = document.querySelector<HTMLElement>('.bottom-bar')!;
						const visibleHeight = bar.offsetHeight + 8 + room;
						Object.assign(visualViewport!, {
							covered: innerHeight - visualViewport!.offsetTop - visibleHeight
						});
						visualViewport!.dispatchEvent(new Event('resize'));
					}, room);
				}

				await setToastRoom(newest.height);
				await expect(visibleToasts.locator('span')).toHaveText(['Added corn']);
				await expectAbove('.bottom-bar');
				await setToastRoom(newest.height - 1);
				await expect(visibleToasts).toHaveCount(0);
				await expect(field).toBeFocused();
				expect(
					await bar.evaluate((el) => {
						const { top, bottom } = el.getBoundingClientRect();
						return (
							top >= visualViewport!.offsetTop &&
							Math.abs(bottom - visualViewport!.offsetTop - visualViewport!.height) <= 1
						);
					})
				).toBe(true);

				// Give the popup space again. Both toasts return without losing focus or text.
				await page.evaluate((covered) => {
					Object.assign(visualViewport!, { covered: covered });
					visualViewport!.dispatchEvent(new Event('resize'));
				}, keyboard);
				await expect(field).toBeFocused();
				await expect(suggestions.getByRole('option')).toHaveCount(5);
				await expect(visibleToasts.locator('span')).toHaveText(['Added eggs', 'Added corn']);
				await expectAbove('.suggestions');
			}

			await field.press('Escape');
			await expect(suggestions).toBeHidden();
			await expectAbove('.bottom-bar');

			// Close the simulated keyboard; the first row can still take a tap.
			await field.fill('');
			await page.evaluate(() => {
				Object.assign(visualViewport!, { offsetTop: 0, covered: 0 });
				visualViewport!.dispatchEvent(new Event('resize'));
			});
			await expect(bar).toHaveCSS('bottom', '0px');
			await expectAbove('.bottom-bar');
			const first = page.getByRole('checkbox', { name: 'almond' });
			await first.tap();
			await expect(first).toBeChecked();
			await expect(toasts(page).filter({ hasText: 'Added corn' })).toBeVisible();
		}
	);
}

test(
	'a toast can be used while a dialog is open',
	{ tag: '@all-engines' },
	async ({ server, openSession }) => {
		// Pressing a toast's x over a dialog closes the toast, not the dialog.
		//
		// A modal dialog makes the rest of the page inert, so the toasts are shown
		// inside the open dialog (decision 145). Before, a tap on the x landed on the
		// backdrop and closed the dialog, which lost the typed text.
		const page = await openSession('phone', PHONE);
		await apiSignIn(page, server);
		await openList(
			page,
			(await apiSeed(page, server, { Groceries: ['milk', 'bread'] })).Groceries,
			'Groceries'
		);
		await expect(toasts(page)).toHaveCount(0, { timeout: 10_000 });

		await page.getByRole('button', { name: 'milk', exact: true }).click();
		const dialog = page.getByRole('dialog');
		await dialog.getByLabel('Item Name').fill('bread');
		await dialog.getByRole('button', { name: 'Save' }).click();
		const toast = toasts(page).filter({ hasText: "'bread' already exists" });
		await expect(toast).toBeVisible();
		// The toast is part of the open dialog, so it is not inert.
		await expect(dialog.locator('.toasts .toast')).toHaveCount(1);
		await expect(page.locator('.toasts')).toHaveCount(1);
		await toast.getByRole('button', { name: 'Dismiss' }).click();
		await expect(toast).toHaveCount(0);
		// The dialog is still open and keeps what was typed.
		await expect(dialog).toBeVisible();
		await expect(dialog.getByLabel('Item Name')).toHaveValue('bread');

		// A second toast goes by itself; the dialog stays open meanwhile.
		await dialog.getByRole('button', { name: 'Save' }).click();
		await expect(toast).toBeVisible();
		await expect(toast).toHaveCount(0, { timeout: 10_000 });
		await expect(dialog).toBeVisible();

		// After the dialog closes, new toasts show in the page again.
		await page.keyboard.press('Escape');
		await expect(dialog).toBeHidden();
		await addItem(page, 'eggs');
		const added = toasts(page).filter({ hasText: 'Added eggs' });
		await expect(added).toBeVisible();
		await expect(page.locator('.toasts')).toHaveCount(1);
		await added.getByRole('button', { name: 'Dismiss' }).click();
		await expect(added).toHaveCount(0);
	}
);

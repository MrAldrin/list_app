/**
 * The bottom bar: "Add or Search" on the list page and "Add New List" on the
 * room page sit at the bottom of a phone screen, within thumb reach.
 */
import type { Locator, Page } from '@playwright/test';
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

async function assertAtBottom(page: Page, locator: Locator): Promise<void> {
	const viewport = page.viewportSize()!;
	const box = await boxOf(locator);
	// Inside the screen and in its lowest part.
	expect(box.y + box.height, JSON.stringify([box, viewport])).toBeLessThanOrEqual(viewport.height);
	expect(box.y, JSON.stringify([box, viewport])).toBeGreaterThan(viewport.height - 120);
}

/** Report a change of the simulated visible area, as a phone does. */
async function moveViewport(
	page: Page,
	change: { offsetTop?: number; covered?: number },
	event = 'resize'
): Promise<void> {
	await page.evaluate(
		([change, event]) => {
			Object.assign(visualViewport!, change);
			visualViewport!.dispatchEvent(new Event(event));
		},
		[change, event] as const
	);
}

test(
	'add controls sit at the bottom and suggestions open upwards',
	{ tag: '@all-engines' },
	async ({ server, openSession }) => {
		const page = await openSession('phone', PHONE);
		await signIn(page, server);
		await expect(page.locator('meta[name="viewport"]')).toHaveAttribute(
			'content',
			/\bviewport-fit=cover\b/
		);
		// These engines have no physical cutout. The bar still needs a bottom gap.
		await expect(page.locator('.bottom-bar')).toHaveCSS('padding-bottom', '12px');
		await assertAtBottom(page, page.getByRole('button', { name: 'Add New List' }));

		await createList(page, 'Groceries');
		const field = page.getByRole('combobox', { name: 'Add or Search' });
		await assertAtBottom(page, field);

		// Enough rows to scroll: the last one can still scroll out from under the bar.
		for (let index = 0; index < 20; index += 1) {
			await addItem(page, `item ${index}`);
		}
		const last = page.getByRole('button', { name: 'item 19', exact: true });
		await last.scrollIntoViewIfNeeded();
		await page.mouse.wheel(0, 5000);
		await page.waitForTimeout(200);
		expect((await boxOf(last)).y + (await boxOf(last)).height).toBeLessThanOrEqual(
			(await boxOf(page.locator('.bottom-bar'))).y + 1
		);
		await assertAtBottom(page, field);

		// Suggestions open above the field, not below it off the screen.
		await field.fill('item 1');
		const suggestions = page.getByRole('listbox', { name: 'Suggestions' });
		await expect(suggestions).toBeVisible();
		expect((await boxOf(suggestions)).y + (await boxOf(suggestions)).height).toBeLessThanOrEqual(
			(await boxOf(field)).y
		);
	}
);

test('controls clear simulated screen cutouts', async ({ server, openSession }) => {
	const [width, height] = [480, 320];
	const [top, right, bottom, left] = [24, 88, 34, 112];
	const page = await openSession('cutout', { viewport: { width: width, height: height } });
	// Chromium lets us supply env(safe-area-inset-*) values without a phone.
	// Use different values on each side and leave a narrow area for menus.
	const cdp = await page.context().newCDPSession(page);
	await cdp.send('Emulation.setSafeAreaInsetsOverride', {
		insets: { top: top, right: right, bottom: bottom, left: left }
	});

	async function assertClear(locator: Locator, bottomGap = bottom): Promise<void> {
		await expect(locator).toBeVisible();
		const box = await boxOf(locator);
		expect(box.x, JSON.stringify(box)).toBeGreaterThanOrEqual(left);
		expect(box.x + box.width, JSON.stringify(box)).toBeLessThanOrEqual(width - right);
		expect(box.y, JSON.stringify(box)).toBeGreaterThanOrEqual(top);
		expect(box.y + box.height, JSON.stringify(box)).toBeLessThanOrEqual(height - bottomGap);
	}

	// The compact bar floats its controls 16px into the home-bar inset: just
	// above the home bar itself, still clear of the side insets.
	const compactGap = bottom - 16;

	await signIn(page, server);
	const switcher = page.getByRole('button', { name: /^Switch room/ });
	await switcher.click();
	await expect(switcher).toHaveAttribute('aria-expanded', 'true');
	const menu = page.locator('[popover]:popover-open');
	await assertClear(menu);
	await page.keyboard.press('Escape');

	const roomMenu = page.getByRole('button', { name: 'Room menu' });
	await roomMenu.click();
	await expect(roomMenu).toHaveAttribute('aria-expanded', 'true');
	await assertClear(menu);
	const logout = menu.getByRole('button', { name: 'Log out' });
	await logout.scrollIntoViewIfNeeded();
	await expect(logout).toBeInViewport({ ratio: 1 });
	await assertClear(logout);
	await page.keyboard.press('Escape');

	const addList = page.getByRole('button', { name: 'Add New List' });
	await assertClear(addList, compactGap);
	await addList.click();
	await assertClear(page.getByRole('dialog', { name: 'New List' }));
	await page.keyboard.press('Escape');

	const url = (
		await apiSeed(page, server, {
			Groceries: Array.from({ length: 20 }, (_, i) => `item ${i}`)
		})
	).Groceries;
	await openList(page, url, 'Groceries');
	const bar = page.locator('.bottom-bar');
	const field = page.getByRole('combobox', { name: 'Add or Search' });
	await expect(bar).toHaveCSS('padding-bottom', `${compactGap}px`);
	await assertClear(field, compactGap);
	await assertClear(page.getByRole('button', { name: 'Add', exact: true }), compactGap);
	// Focus without a phone keyboard does not move the controls.
	await field.focus();
	await expect(bar).toHaveCSS('padding-bottom', `${compactGap}px`);
	await assertClear(field, compactGap);
	await assertClear(page.getByRole('button', { name: 'Add', exact: true }), compactGap);
	await field.blur();
	// The list scrolls, but the opaque header starts at the screen edge
	// and stays there. Only its controls sit below the simulated cutout.
	const screen = page.locator('.screen');
	const header = page.locator('header.bar');
	const title = header.getByRole('heading', { name: 'Groceries' });
	for (const atBottom of [false, true, false]) {
		const scrollTop = await screen.evaluate((el, end) => {
			el.scrollTop = end ? el.scrollHeight : 0;
			return el.scrollTop;
		}, atBottom);
		expect(scrollTop > 0).toEqual(atBottom);
		expect((await boxOf(header)).y).toBe(0);
		await assertClear(title);
		await expect(header).toHaveCSS('backdrop-filter', 'none');
		// The scroll box starts at the top edge: iOS clips the bar, which
		// sits inside the box, to the box's area.
		expect((await boxOf(screen)).y).toBe(0);
	}
	// The page itself may not bounce: iOS 26 blurs the top edge then.
	await expect(page.locator('html')).toHaveCSS('overscroll-behavior-y', 'none');
	expect((await boxOf(page.locator('.connection'))).y).toBeGreaterThanOrEqual(top);
	const listMenu = page.getByRole('button', { name: 'List menu' });
	await listMenu.click();
	await expect(listMenu).toHaveAttribute('aria-expanded', 'true');
	await assertClear(menu);
	await page.keyboard.press('Escape');

	await addItem(page, 'eggs');
	let toast = page.locator('.toast').filter({ hasText: 'Added eggs' });
	await assertClear(toast);
	await toast.getByRole('button', { name: 'Dismiss' }).click();
	await expect(toast).toHaveCount(0);

	// Deleting the test room returns to a page without a bar. Its toast
	// clears only the screen inset; it must not keep the old bar height.
	await page.getByRole('link', { name: 'Back to room' }).click();
	// The screen box stays between pages; the room page starts at the top.
	await expect(page.getByRole('button', { name: 'Add New List' })).toBeVisible();
	expect(await screen.evaluate((el) => el.scrollTop)).toBe(0);
	await page.getByRole('button', { name: 'Room menu' }).click();
	await page.getByRole('button', { name: 'Delete Room' }).click();
	await page.getByLabel('Enter Room Password to Confirm').fill(server.password);
	await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
	await expect(bar).toHaveCount(0);
	toast = page.locator('.toast').filter({ hasText: 'Room deleted' });
	await assertClear(toast);
	await expect(page.locator('.toasts')).toHaveCSS('bottom', `${bottom + 8}px`);
});

test('bottom bar ignores overscroll but lifts for keyboard', async ({ server, openSession }) => {
	const page = await openSession('phone', PHONE);
	// A desktop browser cannot open the phone keyboard or rubber-band like iOS.
	// Simulate the viewport reports but check the actual bar's CSS position.
	await page.addInitScript(`(() => {
        const viewport = Object.assign(new EventTarget(), { offsetTop: 0, covered: 0 });
        Object.defineProperty(viewport, 'height', { get: () => window.innerHeight - viewport.covered });
        Object.defineProperty(window, 'visualViewport', { value: viewport });
    })();`);
	await apiSignIn(page, server);
	await openList(
		page,
		(await apiSeed(page, server, { Groceries: ['milk'] })).Groceries,
		'Groceries'
	);
	const bar = page.locator('.bottom-bar');
	await expect(bar).toHaveCSS('bottom', '0px');

	await moveViewport(page, { offsetTop: -357 }, 'scroll');
	await expect(bar).toHaveCSS('bottom', '0px');

	const field = page.getByRole('combobox', { name: 'Add or Search' });
	await field.focus();
	await moveViewport(page, { offsetTop: 0, covered: 300 });
	await expect(bar).toHaveCSS('bottom', '300px');
	// The keyboard covers the home bar: only a small gap below the field.
	await expect(bar).toHaveCSS('padding-bottom', '8px');
	await field.blur();
	await expect(bar).toHaveCSS('bottom', '0px');
	await expect(bar).toHaveCSS('padding-bottom', '12px');
});

test('screen follows the visible area when ios moves it', async ({ server, openSession }) => {
	// iOS moves the visible area down when the add field gets focus, often by
	// the whole keyboard height. The header and the first rows must stay in view.
	//
	// iOS 26 Safari also shrinks window.innerHeight to the visible height while
	// the keyboard is open (measured on an iPhone); the page height stays.
	const page = await openSession('phone', PHONE);
	await page.addInitScript(`(() => {
        const fullHeight = window.innerHeight;
        const viewport = Object.assign(new EventTarget(), { offsetTop: 0, covered: 0, scale: 1 });
        Object.defineProperty(viewport, 'height', { get: () => fullHeight - viewport.covered });
        Object.defineProperty(window, 'visualViewport', { value: viewport });
        Object.defineProperty(window, 'innerHeight', { get: () => viewport.height });
    })();`);
	await apiSignIn(page, server);
	await openList(
		page,
		(await apiSeed(page, server, { Groceries: ['milk'] })).Groceries,
		'Groceries'
	);
	const viewport = page.viewportSize()!;
	const keyboard = 300;
	const screen = page.locator('.screen');
	await expect(screen).toHaveCSS('top', '0px');
	await expect(screen).toHaveCSS('bottom', '0px');

	const field = page.getByRole('combobox', { name: 'Add or Search' });
	await field.focus();
	// The whole visible area moved down by the keyboard height.
	await moveViewport(page, { offsetTop: keyboard, covered: keyboard });
	await expect(screen).toHaveCSS('top', `${keyboard}px`);
	const bar = page.locator('.bottom-bar');
	await expect(bar).toHaveCSS('padding-bottom', '8px');
	const visibleTop = keyboard;
	const visibleBottom = viewport.height;
	const header = await boxOf(page.locator('header.bar'));
	const row = await boxOf(page.getByRole('button', { name: 'milk', exact: true }));
	const barBox = await boxOf(bar);
	expect(header.y, JSON.stringify(header)).toBeGreaterThanOrEqual(visibleTop);
	expect(header.y, JSON.stringify(header)).toBeLessThan(visibleTop + 60);
	expect(header.y + header.height, JSON.stringify([header, row])).toBeLessThanOrEqual(row.y);
	expect(row.y + row.height, JSON.stringify([row, barBox])).toBeLessThanOrEqual(barBox.y);
	expect(barBox.y + barBox.height, JSON.stringify(barBox)).toBeLessThanOrEqual(visibleBottom + 1);

	// An item added now shows between the header and the bar.
	await field.fill('eggs');
	await page.getByRole('button', { name: 'Add', exact: true }).click();
	const eggs = page.getByRole('button', { name: 'eggs', exact: true });
	await expect(eggs).toBeVisible();
	expect((await boxOf(eggs)).y).toBeGreaterThanOrEqual(visibleTop);
	expect((await boxOf(eggs)).y + (await boxOf(eggs)).height).toBeLessThanOrEqual(
		(await boxOf(bar)).y
	);

	await field.blur();
	await expect(screen).toHaveCSS('top', '0px');
	await expect(bar).toHaveCSS('padding-bottom', '12px');
});

test(
	'bar is a compact pill until the field has focus',
	{ tag: '@all-engines' },
	async ({ server, openSession }) => {
		const page = await openSession('phone', PHONE);
		await apiSignIn(page, server);
		await openList(
			page,
			(await apiSeed(page, server, { Groceries: ['milk'] })).Groceries,
			'Groceries'
		);
		const bar = page.locator('.bottom-bar');
		const field = page.getByRole('combobox', { name: 'Add or Search' });
		const add = page.getByRole('button', { name: 'Add', exact: true });
		await expect(bar).toHaveClass(/\bcompact\b/);
		// Only the controls show: a background or border draws a line over the rows.
		await expect(bar).toHaveCSS('background-image', 'none');
		await expect(bar).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
		await expect(bar).toHaveCSS('border-top-width', '0px');
		// The + keeps the full touch size inside the pill.
		expect((await boxOf(add)).width).toBeGreaterThanOrEqual(44);
		expect((await boxOf(add)).height).toBeGreaterThanOrEqual(44);

		// Desktop engines do not show a phone keyboard. Check the focus request
		// on a real tap, not just the position after a simulated viewport change.
		await field.evaluate((input) => {
			const focus = input.focus.bind(input);
			const requests: (boolean | undefined)[] = [];
			Object.assign(window, { focusRequests: requests });
			input.focus = (options) => {
				requests.push(options?.preventScroll);
				focus(options);
			};
		});
		await field.tap();
		await expect(field).toBeFocused();
		expect(await page.evaluate('focusRequests')).toEqual([true]);
		await page.keyboard.type('bread');
		await field.blur();
		// Returning to a draft must leave native caret placement alone.
		await field.tap();
		await expect(field).toBeFocused();
		await expect(field).toHaveValue('bread');
		expect(await page.evaluate('focusRequests')).toEqual([true]);
		await field.fill('');
		await field.blur();

		// + with a blank field opens the field instead of adding nothing.
		// (Playwright's WebKit sends no click for a tap on a button that keeps
		// the focus, the old Add button included; a mouse click checks the logic.)
		await add.click();
		await expect(field).toBeFocused();
		expect(await page.evaluate('focusRequests')).toEqual([true, true]);
		await expect(bar).not.toHaveClass(/\bcompact\b/);
		await page.keyboard.type('eggs');
		await add.click();
		await expect(page.getByRole('button', { name: 'eggs', exact: true })).toBeVisible();
		await expect(field).toBeFocused();

		await field.blur();
		await expect(bar).toHaveClass(/\bcompact\b/);
	}
);

test(
	'a tap outside only closes the keyboard',
	{ tag: '@all-engines' },
	async ({ server, openSession }) => {
		const page = await openSession('phone', PHONE);
		// Simulate the phone keyboard: it opens with the field's focus and closes
		// with its blur, as on iOS.
		await page.addInitScript(`(() => {
        const viewport = Object.assign(new EventTarget(), { offsetTop: 0, covered: 0 });
        Object.defineProperty(viewport, 'height', { get: () => window.innerHeight - viewport.covered });
        Object.defineProperty(window, 'visualViewport', { value: viewport });
        const keyboard = (covered) => () => {
            viewport.covered = covered;
            viewport.dispatchEvent(new Event('resize'));
        };
        addEventListener('focusin', keyboard(300));
        addEventListener('focusout', keyboard(0));
    })();`);
		await apiSignIn(page, server);
		await openList(
			page,
			(await apiSeed(page, server, { Groceries: ['milk'] })).Groceries,
			'Groceries'
		);
		const field = page.getByRole('combobox', { name: 'Add or Search' });
		const milk = page.getByRole('button', { name: 'milk', exact: true });
		const dialog = page.getByRole('dialog');

		await field.tap();
		await expect(field).toBeFocused();
		// The tap closes the keyboard; it does not open the item.
		await milk.tap();
		await expect(field).not.toBeFocused();
		await expect(page.locator('.bottom-bar')).toHaveClass(/\bcompact\b/);
		await page.waitForTimeout(300);
		await expect(dialog).toHaveCount(0);
		// With the keyboard closed, the next tap opens the item as usual.
		await milk.tap();
		await expect(dialog).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(dialog).toHaveCount(0);

		// A toast's button works while the keyboard is open.
		await field.tap();
		await page.keyboard.type('eggs');
		await page.keyboard.press('Enter');
		const toast = page.locator('.toast').filter({ hasText: 'Added eggs' });
		await expect(field).toBeFocused();
		await toast.getByRole('button', { name: 'Dismiss' }).tap();
		await expect(toast).toHaveCount(0);

		// A mouse click (no on-screen keyboard) acts at once.
		await field.focus();
		await milk.click();
		await expect(dialog).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(dialog).toHaveCount(0);

		// Android's back button closes the keyboard but keeps the focus: a tap
		// then acts at once.
		await field.tap();
		await moveViewport(page, { covered: 0 });
		await expect(page.locator(':root')).not.toHaveAttribute('data-keyboard', '');
		await expect(field).toBeFocused();
		await milk.tap();
		await expect(dialog).toBeVisible();
	}
);

test(
	'the + circle keeps an even gap inside the pill with larger text',
	{ tag: '@all-engines' },
	async ({ server, openSession }) => {
		const page = await openSession('phone', PHONE);
		await apiSignIn(page, server);
		await openList(
			page,
			(await apiSeed(page, server, { Groceries: ['milk'] })).Groceries,
			'Groceries'
		);
		// A phone set to larger text makes 1rem larger than 16px.
		for (const size of ['16px', '20px', '24px']) {
			await page.evaluate((size) => (document.documentElement.style.fontSize = size), size);
			const pill = await boxOf(page.locator('.bottom-bar form'));
			const circle = await boxOf(page.locator('.bottom-bar .plus'));
			const above = circle.y - pill.y;
			const below = pill.y + pill.height - circle.y - circle.height;
			const right = pill.x + pill.width - circle.x - circle.width;
			expect(above, size).toBeGreaterThanOrEqual(4);
			expect(Math.abs(above - below), size).toBeLessThanOrEqual(1);
			expect(Math.abs(above - right), size).toBeLessThanOrEqual(1);
		}
	}
);

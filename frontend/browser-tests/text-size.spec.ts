/**
 * Every main screen lines up when the phone uses larger text.
 *
 * Larger text raises the root font size. Sizes in rem grow with it and sizes in
 * px do not, so a mix of both makes controls overlap or leave the screen. Each
 * step opens a screen and checks the controls on it. Set TEXT_LOOK to a folder
 * to save a picture of each screen as well.
 */
import path from 'node:path';
import { NO_WORKER, addListTag, adminSignIn, apiSeed, apiSignIn, appUrl } from './support/app';
import { dismissToasts, goOffline, openList, roomAppUrl } from './support/app';
import { expect, test } from './support/fixtures';
import { BELL, days } from './support/steps';

/** What is wrong with the controls on screen, in words. */
function layoutProblems(): string[] {
	const problems: string[] = [];
	const dialog = [...document.querySelectorAll('dialog[open], :popover-open')]
		.filter((element) => !element.matches('.toasts'))
		.at(-1);
	const top = dialog ?? document.body;
	const name = (element: Element) =>
		`${element.tagName.toLowerCase()} "${(element.getAttribute('aria-label') ?? element.textContent).trim().slice(0, 30)}"`;
	const within = (element: Element, test: (style: CSSStyleDeclaration) => boolean) => {
		for (let at: Element | null = element; at; at = at.parentElement)
			if (test(getComputedStyle(at))) return true;
		return false;
	};
	if (document.documentElement.scrollWidth > innerWidth) problems.push('the page scrolls sideways');
	for (const box of [top, ...top.querySelectorAll('*')]) {
		if (box.scrollWidth > box.clientWidth + 1 && getComputedStyle(box).overflowX === 'auto')
			if (!box.matches('.chips')) problems.push(`${name(box)} scrolls sideways`);
	}
	const controls = [
		...top.querySelectorAll<HTMLElement>('button, a, input, select, textarea, summary, h1, h2')
	].filter((element) => {
		const { width, height } = element.getBoundingClientRect();
		return (
			width > 1 &&
			height > 1 &&
			element.checkVisibility() &&
			!within(element, (s) => s.overflowX === 'auto' && s.scrollbarWidth === 'none')
		);
	});
	// A form dialog keeps its padding free on both sides; menus use their full width.
	const box = top.getBoundingClientRect();
	const padding = top.matches('dialog') ? parseFloat(getComputedStyle(top).paddingLeft) : 0;
	const start = Math.max(box.left + padding, 0);
	const end = Math.min(box.right - padding, innerWidth);
	/** How far the hint in an empty field is wider than the field. */
	const placeholderWidth = (field: HTMLInputElement) => {
		if (field.value || !field.placeholder) return 0;
		const pen = document.createElement('canvas').getContext('2d')!;
		const style = getComputedStyle(field);
		const hint = getComputedStyle(field, '::placeholder');
		pen.font = `${hint.fontWeight} ${hint.fontSize} ${hint.fontFamily}`;
		const room = field.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
		return pen.measureText(field.placeholder).width - room;
	};
	for (const element of controls) {
		const { left, right } = element.getBoundingClientRect();
		if (left < start - 0.5 || right > end + 0.5)
			problems.push(`${name(element)} is outside its page or dialog (${left} to ${right})`);
		if (element.matches('input') && placeholderWidth(element as HTMLInputElement) > 0)
			problems.push(`${name(element)} cuts off its hint`);
		const style = getComputedStyle(element);
		if (element.matches('button, a, h1, h2') && style.textOverflow !== 'ellipsis') {
			if (element.scrollWidth > element.clientWidth + 1)
				problems.push(`${name(element)} is too narrow for its text`);
			if (element.scrollHeight > element.clientHeight + 4)
				problems.push(`${name(element)} is too low for its text`);
		}
	}
	const floating = (element: Element) =>
		element.closest('.bottom-bar, .list-top-bar, .toasts') !== null;
	controls.forEach((one, index) => {
		for (const other of controls.slice(index + 1)) {
			if (one.contains(other) || other.contains(one)) continue;
			// The bars float over the rows by design.
			if (floating(one) !== floating(other)) continue;
			const a = one.getBoundingClientRect();
			const b = other.getBoundingClientRect();
			const x = Math.min(a.right, b.right) - Math.max(a.left, b.left);
			const y = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
			if (x > 1.5 && y > 1.5) problems.push(`${name(one)} and ${name(other)} overlap`);
		}
	});
	return problems;
}

for (const size of [16, 20, 24]) {
	test(
		`every main screen lines up with ${size} px text`,
		{ tag: '@all-engines' },
		async ({ server, openSession }) => {
			test.setTimeout(90_000);
			const page = await openSession('phone', { ...NO_WORKER, deviceScaleFactor: 2 });
			await page.addInitScript((size) => {
				const apply = () => {
					// Null when the script runs before the page has its first element.
					const root = document.documentElement as HTMLElement | null;
					root?.style.setProperty('font-size', `${size}px`);
				};
				apply();
				document.addEventListener('DOMContentLoaded', apply);
			}, size);
			let count = 0;
			async function check(screen: string): Promise<void> {
				await page.waitForTimeout(250);
				count += 1;
				if (process.env.TEXT_LOOK)
					await page.screenshot({
						path: path.join(
							process.env.TEXT_LOOK,
							`${String(count).padStart(2, '0')}-${screen.replaceAll(' ', '-')}-${size}.png`
						)
					});
				expect
					.soft(await page.evaluate(layoutProblems), `${screen} with ${size} px text`)
					.toEqual([]);
			}
			const button = (name: string | RegExp) => page.getByRole('button', { name, exact: true });
			const close = () => page.keyboard.press('Escape');

			await page.goto(appUrl(server));
			await expect(button('Open Room')).toBeVisible();
			await check('start page');
			await page.goto(roomAppUrl(server));
			await expect(page.getByLabel('Room Password')).toBeVisible();
			await check('sign in');

			await apiSignIn(page, server);
			const { Groceries: url } = await apiSeed(page, server, {
				Groceries: [
					'milk',
					{ name: 'bread', date: days(0) },
					'organic rolled oats from the shop',
					'eggs'
				],
				'A long list name for the summer cabin': ['nails']
			});
			await page.goto(roomAppUrl(server));
			await expect(button('Add New List')).toBeVisible();
			await check('room');
			await button('Add New List').click();
			await check('new list');
			await close();
			await button(/^Switch room/).click();
			await check('room switcher');
			await close();
			await button(BELL).click();
			await check('due items');
			await close();
			for (const item of [
				'Share Room',
				'How to add to home screen',
				'Appearance',
				'Rename Room',
				'Change Password',
				'Delete Room'
			]) {
				await button('Room menu').click();
				if (item === 'Share Room') await check('room menu');
				await button(item).click();
				await expect(page.getByRole('dialog')).toBeVisible();
				await check(item.toLowerCase());
				await close();
				await expect(page.getByRole('dialog')).toHaveCount(0);
			}

			await openList(page, url, 'Groceries');
			await expect(button('Options')).toBeEnabled();
			await check('list');
			const field = page.getByLabel('Add or Search');
			await field.fill('e');
			await check('list search');
			await field.fill('');
			await button('List menu').click();
			await check('list menu');
			await close();
			await button('Options').click();
			await check('list options');
			await addListTag(page, 'Lidl');
			await addListTag(page, 'Market');
			await dismissToasts(page);
			await button('Tags').click();
			await expect(page.getByRole('dialog')).toBeVisible();
			await check('tags');
			await button('Color of Lidl').click();
			await check('tag colors');
			await button('Close').click();
			await page.getByRole('switch', { name: 'Show quantities' }).click();
			await page.getByRole('switch', { name: 'Hide checked-off items' }).click();
			await page.locator('.modes label', { hasText: 'After X days' }).click();
			await check('all list options');
			await page.locator('ul.items').evaluate((list) => list.scrollIntoView({ block: 'center' }));
			await check('rows with all controls');
			await button('Done').click();
			await button('Lidl tag for milk').click();
			await page.getByRole('checkbox', { name: 'eggs' }).check();
			await check('list with tags');
			await dismissToasts(page);
			await button(/^bread/).click();
			await expect(page.getByRole('dialog')).toBeVisible();
			await check('edit item');
			await page.getByRole('dialog').evaluate((dialog) => {
				for (const box of [dialog, ...dialog.querySelectorAll('*')])
					box.scrollTop = box.scrollHeight;
			});
			await check('edit item end');
			await close();
			await goOffline(page);
			await page.goto(url);
			await expect(page.getByText('Offline — changes are saved')).toBeVisible();
			await check('list offline');
			await page.context().unrouteAll();

			await page.goto(appUrl(server, 'admin'));
			await expect(page.getByLabel('Password')).toBeVisible();
			await check('admin sign in');
			await adminSignIn(page, server);
			await check('admin');
			await button('Create New Room').click();
			await check('admin new room');
			await close();
			await button('Generate 7-day invitation').click();
			await expect(page.getByRole('dialog')).toBeVisible();
			await check('invitation');
			await page.goto(await page.getByLabel('Invitation link').inputValue());
			await expect(page.getByLabel('Room name')).toBeVisible();
			await check('create room');
		}
	);
}

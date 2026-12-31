/** Svelte list page: items, quantities, edits, undo, tags and hide-done. */
import { isDeepStrictEqual } from 'node:util';
import type { Route } from '@playwright/test';
import {
	PHONE,
	addItem,
	addListTag,
	apiSeed,
	apiSignIn,
	createList,
	dismissToasts,
	itemNames,
	openList,
	signIn,
	waitUntil,
	boxOf
} from './support/app';
import { expect, test } from './support/fixtures';
import { pageState, waitForApiIdle } from './support/sessions';
import { savedOp } from './support/steps';

test('edit item gives name and notes room on a phone', async ({ server, openSession }) => {
	const page = await openSession('phone', PHONE);
	await apiSignIn(page, server);
	const longName = 'Organic rolled oats from the shop next to the train station';
	const url = (await apiSeed(page, server, { Groceries: [longName] })).Groceries;
	await openList(page, url, 'Groceries');
	await page.getByRole('button', { name: longName, exact: true }).click();

	const dialog = page.getByRole('dialog', { name: 'Edit Item' });
	const name = dialog.getByRole('textbox', { name: 'Item Name' });
	const notes = dialog.getByRole('textbox', { name: 'Description / Notes' });
	await expect(name).toHaveValue(longName);
	expect(await name.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
	expect(await name.evaluate((el) => el.scrollHeight <= el.clientHeight)).toBe(true);
	expect((await boxOf(dialog)).x).toBeLessThanOrEqual(8);
	// The notes start small and grow with their text, up to a limit.
	const height = () => notes.evaluate((el) => el.clientHeight);
	const small = await height();
	expect(small).toBeLessThan(130);
	await notes.fill('line\n'.repeat(5));
	await expect.poll(height).toBeGreaterThan(small);
	await notes.fill('line\n'.repeat(60));
	// At least 12 lines, and Save stays in view.
	const lines = () =>
		notes.evaluate((el) => {
			const style = getComputedStyle(el);
			const text = el.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
			return text / parseFloat(style.lineHeight);
		});
	expect(await lines()).toBeGreaterThanOrEqual(12);
	await expect(dialog.getByRole('button', { name: 'Save' })).toBeInViewport({ ratio: 1 });
	await notes.fill('');
	await expect(dialog.getByRole('button', { name: 'Save' })).toBeInViewport({ ratio: 1 });

	// Notes still accept line breaks; Enter in the name still saves the form.
	await notes.fill('First line');
	await notes.press('Enter');
	await notes.pressSequentially('Second line');
	await name.press('Enter');
	await expect(dialog).not.toBeVisible();
	await page.getByRole('button', { name: `${longName} (has notes)`, exact: true }).click();
	await expect(notes).toHaveValue(`First line
Second line`);
});

test(
	'notes fill the screen above the phone keyboard',
	{ tag: '@all-engines' },
	async ({ server, openSession }) => {
		const page = await openSession('phone', { ...PHONE, viewport: { width: 390, height: 695 } });
		// A desktop browser has no phone keyboard: report one that leaves 365px.
		await page.addInitScript(() => {
			const viewport = Object.assign(new EventTarget(), { height: 695, offsetTop: 0, scale: 1 });
			Object.defineProperty(window, 'visualViewport', { value: viewport });
		});
		const keyboard = (height: number) =>
			page.evaluate((height) => {
				Object.assign(visualViewport!, { height });
				visualViewport!.dispatchEvent(new Event('resize'));
			}, height);
		await apiSignIn(page, server);
		await openList(page, (await apiSeed(page, server, { Food: ['milk'] })).Food, 'Food');
		await page.getByRole('button', { name: 'milk', exact: true }).click();
		const dialog = page.getByRole('dialog', { name: 'Edit Item' });
		const notes = dialog.getByRole('textbox', { name: 'Description / Notes' });
		const save = dialog.getByRole('button', { name: 'Save' });
		const others = [
			dialog.getByRole('heading', { name: 'Edit Item' }),
			dialog.getByRole('textbox', { name: 'Item Name' }),
			dialog.getByRole('group', { name: 'Quantity' }),
			dialog.getByRole('button', { name: 'Picture' }),
			dialog.getByRole('button', { name: 'Delete Item' })
		];
		const expectOthers = async (visible: boolean) => {
			for (const other of others) await expect(other).toBeVisible({ visible });
		};

		// The row that sticks to the bottom does not cover the row above it.
		const quantityRow = await boxOf(dialog.getByRole('group', { name: 'Quantity' }));
		const deleteButton = await boxOf(dialog.getByRole('button', { name: 'Delete Item' }));
		expect(deleteButton.y).toBeGreaterThanOrEqual(quantityRow.y + quantityRow.height + 8);

		// The name keeps the normal form.
		await dialog.getByRole('textbox', { name: 'Item Name' }).focus();
		await keyboard(365);
		await expectOthers(true);

		await notes.focus();
		await expectOthers(false);
		// Full height from the first line, so nothing moves while typing.
		const empty = await boxOf(notes);
		expect(empty.height).toBeGreaterThan(200);
		await notes.fill('line\n'.repeat(60));
		expect((await boxOf(notes)).height).toBeCloseTo(empty.height, 0);
		const row = await boxOf(save);
		expect(row.y).toBeGreaterThanOrEqual(empty.y + empty.height);
		expect(row.y + row.height).toBeLessThanOrEqual(365);

		// A pull down scrolls long notes first; at their top it closes the keyboard.
		const pull = () =>
			notes.evaluate((el) => {
				for (const [type, clientY] of [
					['touchstart', 100],
					['touchmove', 160]
				] as const) {
					const event = new Event(type, { bubbles: true });
					el.dispatchEvent(Object.assign(event, { touches: [{ clientY }] }));
				}
			});
		await notes.evaluate((el) => (el.scrollTop = 200));
		await pull();
		await expect(notes).toBeFocused();
		await notes.evaluate((el) => (el.scrollTop = 0));
		await pull();
		await expect(notes).not.toBeFocused();
		await keyboard(695);
		await expectOthers(true);

		// Save works with one tap while the keyboard is open.
		await notes.focus();
		await keyboard(365);
		await expectOthers(false);
		await notes.fill('Two litres');
		await save.click();
		await expect(dialog).toBeHidden();
		await expect(page.getByRole('button', { name: 'milk (has notes)' })).toBeVisible();
	}
);

test(
	'suggestion keyboard tab and touch selection',
	{ tag: ['@all-engines', '@core'] },
	async ({ server, openSession }) => {
		const page = await openSession('phone', PHONE);
		await apiSignIn(page, server);
		await openList(page, (await apiSeed(page, server, { Groceries: [] })).Groceries, 'Groceries');
		const field = page.getByLabel('Add or Search');

		// Enter adds exactly the typed text, even when an existing name is suggested.
		await field.fill('milk');
		await field.press('Enter');
		await expect(page.getByText('Added milk')).toBeVisible();
		await dismissToasts(page);
		await page.getByRole('checkbox', { name: 'milk' }).check();

		await field.fill('mil');
		await expect(page.getByRole('option', { name: 'milk' })).toBeVisible();
		await field.press('Enter');
		await expect(page.getByText('Added mil')).toBeVisible();
		await expect(itemNames(page)).toHaveText(['mil', 'milk']);

		// Tab continues to the Add button; it neither chooses nor submits a suggestion.
		await field.fill('mil');
		await field.press('Tab');
		await expect(page.getByRole('button', { name: 'Add', exact: true })).toBeFocused();
		await expect(field).toHaveValue('mil');
		await expect(itemNames(page)).toHaveText(['mil', 'milk']);

		// Arrow + Enter chooses the highlighted checked item and restores it.
		await field.focus();
		await field.fill('ilk');
		const option = page.getByRole('option', { name: 'milk' });
		await field.press('ArrowDown');
		await expect(option).toHaveAttribute('aria-selected', 'true');
		await field.press('Enter');
		await expect(page.getByText('Restored milk!')).toBeVisible();
		await expect(page.getByRole('checkbox', { name: 'milk' })).not.toBeChecked();

		// A touch tap on an option selects it too, without moving focus off the field.
		await dismissToasts(page);
		await page.getByRole('checkbox', { name: 'milk' }).check();
		await field.fill('ilk');
		await option.tap();
		await expect(page.getByText('Restored milk!')).toBeVisible();
		await expect(page.getByRole('checkbox', { name: 'milk' })).not.toBeChecked();
		await expect(field).toBeFocused();
	}
);

test('usual items open on blank focus with keyboard and touch', async ({ server, openSession }) => {
	const page = await openSession('phone', PHONE);
	await apiSignIn(page, server);
	await openList(
		page,
		(await apiSeed(page, server, { Groceries: ['milk'] })).Groceries,
		'Groceries'
	);

	const checkbox = page.getByRole('checkbox', { name: 'milk' });
	const savedPromise = page.waitForResponse(savedOp);
	await checkbox.check();
	await savedPromise;
	const field = page.getByLabel('Add or Search');
	await field.fill('milk');
	const saved2Promise = page.waitForResponse(savedOp);
	await field.press('Enter');
	await saved2Promise;
	await expect(page.getByText('Restored milk!')).toBeVisible();
	await dismissToasts(page);
	const saved3Promise = page.waitForResponse(savedOp);
	await checkbox.check();
	await saved3Promise;
	expect(server.query('SELECT done, add_count FROM items')).toEqual([[1, 2]]);

	// Usual items take no space until the blank field is focused.
	const usual = page.getByRole('listbox', { name: 'Usual items' });
	await expect(usual).toHaveCount(0);
	await field.focus();
	const shortcut = usual.getByRole('option', { name: /^milk Added \d+ times$/ });
	await expect(shortcut).toBeVisible();
	// Options are as tall as their text: a one-line option is shorter than a
	// 44 px control, so the popup stays short above the keyboard.
	const height = await shortcut.evaluate((element) => element.getBoundingClientRect().height);
	expect(height).toBeGreaterThanOrEqual(30);
	expect(height).toBeLessThan(44);

	// The keyboard uses the normal combobox rules: arrow down, then Enter.
	await field.press('ArrowDown');
	await expect(field).toHaveAttribute('aria-activedescendant', /.+/);
	const saved4Promise = page.waitForResponse(savedOp);
	await field.press('Enter');
	await saved4Promise;
	await expect(page.getByText('Restored milk!').last()).toBeVisible();
	await expect(field).toBeFocused();
	await expect(usual).toHaveCount(0);

	// With the checked item back on the list, a touch tap restores it too.
	await dismissToasts(page);
	const saved5Promise = page.waitForResponse(savedOp);
	await checkbox.check();
	await saved5Promise;
	await field.focus();
	await expect(shortcut).toBeVisible();
	await shortcut.tap();
	await expect(page.getByText('Restored milk!').last()).toBeVisible();
	await expect(field).toBeFocused();
	await expect(usual).toHaveCount(0);

	// Escape closes it; typing shows the normal suggestions instead.
	await dismissToasts(page);
	const saved6Promise = page.waitForResponse(savedOp);
	await checkbox.check();
	await saved6Promise;
	await field.focus();
	await expect(shortcut).toBeVisible();
	await field.press('Escape');
	await expect(usual).toHaveCount(0);
	await field.fill('mil');
	await expect(page.getByRole('listbox', { name: 'Suggestions' })).toBeVisible();
	await expect(usual).toHaveCount(0);
});

test(
	'offline unicode add reconciles to the server mapping',
	{ tag: '@all-engines' },
	async ({ server, openSession }) => {
		const page = await openSession('unicode-add', { ...PHONE, serviceWorkers: 'block' });
		await apiSignIn(page, server);
		const url = (await apiSeed(page, server, { Unicode: [] })).Unicode;
		await openList(page, url, 'Unicode');
		const oldName = '\u1c89';
		const newName = '\u1c8a';
		await addItem(page, oldName);

		await page.context().route('**/api/v1/**', (route) => route.abort());
		await page.goto(url);
		await expect(page.getByText('Offline — changes are saved')).toBeVisible();
		await expect(page.getByRole('button', { name: 'Add' })).toBeEnabled();
		await expect(itemNames(page)).toHaveText([oldName]);

		const browserSeesDuplicate = await page.evaluate(
			'String.fromCodePoint(0x1c89).toLowerCase() === String.fromCodePoint(0x1c8a).toLowerCase()'
		);
		const field = page.getByLabel('Add or Search');
		await field.fill(newName);
		await field.press('Enter');
		await expect(
			page.getByText('Queued; the server will check this item when online.')
		).toBeVisible();
		await expect(page.getByText(`Added ${newName}`, { exact: true })).toHaveCount(0);
		await expect(field).toHaveValue('');
		await expect(itemNames(page)).toHaveText(browserSeesDuplicate ? [oldName] : [oldName, newName]);

		const sent: { name: string }[] = [];
		page.on('request', (request) => {
			if (request.url().endsWith('/ops')) sent.push(JSON.parse(request.postData()!));
		});
		await page.context().unroute('**/api/v1/**');
		await page.evaluate("window.dispatchEvent(new Event('online'))");
		// The server's own case table is older than this letter pair: it keeps both.
		const expected = [oldName, newName];
		await waitUntil(
			page,
			() =>
				isDeepStrictEqual(
					server.query('SELECT name FROM items ORDER BY id'),
					expected.map((name) => [name])
				),
			'The server did not settle the queued Unicode add.'
		);
		await waitUntil(page, () => sent.length > 0, 'The queued Unicode add was not replayed.');
		expect(sent.at(-1)?.name).toEqual(newName);
		await expect(itemNames(page)).toHaveText(expected);
	}
);

test('offline unicode add is removed after server rejection', async ({ server, openSession }) => {
	const page = await openSession('unicode-rejection', { ...PHONE, serviceWorkers: 'block' });
	await apiSignIn(page, server);
	const url = (await apiSeed(page, server, { Unicode: [] })).Unicode;
	await openList(page, url, 'Unicode');
	const oldName = '\u1c89';
	const newName = '\u1c8a';
	await addItem(page, oldName);
	const itemUid = server.query('SELECT uid FROM items')[0][0];
	const seq = server.query('SELECT change_seq FROM rooms')[0][0];

	await page.context().route('**/api/v1/**', (route) => route.abort());
	await page.goto(url);
	await expect(page.getByText('Offline — changes are saved')).toBeVisible();
	const browserSeesDuplicate = await page.evaluate(
		'String.fromCodePoint(0x1c89).toLowerCase() === String.fromCodePoint(0x1c8a).toLowerCase()'
	);
	const field = page.getByLabel('Add or Search');
	await field.fill(newName);
	await field.press('Enter');
	await expect(
		page.getByText('Queued; the server will check this item when online.')
	).toBeVisible();
	await expect(page.getByText(`Added ${newName}`, { exact: true })).toHaveCount(0);
	await expect(itemNames(page)).toHaveText(browserSeesDuplicate ? [oldName] : [oldName, newName]);

	const sent: { name: string }[] = [];

	async function rejectAsDuplicate(route: Route) {
		const op = JSON.parse(route.request().postData()!);
		if (op.type !== 'item.add' || op.name !== newName) {
			await route.continue();
			return;
		}
		sent.push(op);
		await route.fulfill({
			status: 200,
			contentType: 'application/json',
			body: JSON.stringify({
				op_id: op.op_id,
				status: 'rejected',
				code: 'duplicate_active',
				message: 'The server considers this a duplicate.',
				seq: seq,
				item_uid: itemUid
			})
		});
	}

	await page.context().unroute('**/api/v1/**');
	await page.context().route('**/api/v1/rooms/*/ops', rejectAsDuplicate);
	await page.evaluate("window.dispatchEvent(new Event('online'))");
	await waitUntil(page, () => sent.length > 0, 'The queued duplicate was not replayed.');
	await expect(itemNames(page)).toHaveText([oldName]);
	await expect(page.getByText(`Added ${newName}`, { exact: true })).toHaveCount(0);
	expect(sent[0].name).toEqual(newName);
	expect(server.query('SELECT name FROM items ORDER BY id')).toEqual([[oldName]]);
});

test(
	'add restore check quantity edit and undo',
	{ tag: ['@smoke', '@all-engines', '@core'] },
	async ({ server, openSession }) => {
		const page = await openSession('phone', PHONE);
		await page.clock.install();
		await signIn(page, server);
		await createList(page, 'Groceries');
		// The cached list can render before it is ready to send edits online.
		await expect(page.getByText('Share List', { exact: true })).toBeEnabled();
		const field = page.getByLabel('Add or Search');

		// Add: names are trimmed and keep their case; the field clears and keeps focus.
		await field.fill('  Milk ');
		await field.press('Enter');
		await expect(page.getByText('Added Milk')).toBeVisible();
		await expect(field).toHaveValue('');
		await expect(field).toBeFocused();
		await addItem(page, 'bread');
		await addItem(page, 'apples');
		await expect(itemNames(page)).toHaveText(['apples', 'bread', 'Milk']);

		// A duplicate is not added twice.
		await field.fill('MILK');
		await field.press('Enter');
		await expect(page.getByText("'MILK' is already on the list")).toBeVisible();
		await expect(itemNames(page)).toHaveCount(3);

		// Check off: the item moves below the open items; uncheck moves it back.
		const savedPromise = page.waitForResponse(savedOp);
		await page.getByRole('checkbox', { name: 'apples' }).check();
		await savedPromise;
		// Advance the browser's 1.5 s tap-settling timer before asserting the order.
		await page.clock.runFor(1500);
		await expect(itemNames(page)).toHaveText(['bread', 'Milk', 'apples']);
		await page.getByRole('checkbox', { name: 'apples' }).uncheck();
		await page.clock.runFor(1500);
		await expect(itemNames(page)).toHaveText(['apples', 'bread', 'Milk']);

		// Each check and uncheck names the item in a toast with Undo.
		await expect(page.getByText('Checked apples', { exact: true })).toBeVisible();
		await expect(page.getByText('Unchecked apples')).toBeVisible();
		const saved2Promise = page.waitForResponse(savedOp);
		await page.getByRole('checkbox', { name: 'bread' }).check();
		await saved2Promise;
		await page
			.locator('.toast', { hasText: 'Checked bread' })
			.getByRole('button', { name: 'Undo' })
			.click();
		await expect(page.getByRole('checkbox', { name: 'bread' })).not.toBeChecked();
		await expect(itemNames(page)).toHaveText(['apples', 'bread', 'Milk']);

		// Adding a checked-off item restores it (here through a suggestion).
		const saved3Promise = page.waitForResponse(savedOp);
		await page.getByRole('checkbox', { name: 'apples' }).check();
		await saved3Promise;
		await expect(page.getByRole('checkbox', { name: 'apples' })).toBeChecked();
		await field.fill('app');
		await page
			.getByRole('listbox', { name: 'Suggestions' })
			.getByRole('option', { name: 'apples' })
			.click();
		await expect(page.getByText('Restored apples!')).toBeVisible();
		await expect(page.getByRole('checkbox', { name: 'apples' })).not.toBeChecked();

		// Keyboard: arrows highlight a suggestion, Enter picks it, Escape closes.
		// The field is a combobox, so screen readers hear the highlighted option.
		const suggestions = page.getByRole('listbox', { name: 'Suggestions' });
		await field.fill('a');
		await expect(field).toHaveAttribute('aria-expanded', 'true');
		await field.press('Escape');
		await expect(suggestions).toBeHidden();
		await expect(field).toHaveAttribute('aria-expanded', 'false');
		await field.fill('bre');
		await field.press('ArrowDown');
		const bread = suggestions.getByRole('option', { name: 'bread' });
		await expect(bread).toHaveAttribute('aria-selected', 'true');
		await expect(field).toHaveAttribute('aria-activedescendant', (await bread.getAttribute('id'))!);
		await field.press('Enter');
		await expect(page.getByText("'bread' is already on the list")).toBeVisible();

		// Leaving the field hides the suggestions but keeps the text; back shows them.
		await field.fill('mi');
		await expect(suggestions).toBeVisible();
		await field.blur();
		await expect(suggestions).toBeHidden();
		await expect(field).toHaveValue('mi');
		await field.focus();
		await expect(suggestions).toBeVisible();
		await field.fill('');

		// Quantity: shown from Options; "Less" is disabled at 1.
		await page.getByRole('button', { name: 'Options' }).click();
		await page.getByRole('switch', { name: 'Show quantities' }).check();
		const quantity = page.getByRole('group', { name: 'Quantity of Milk' });
		await page.getByRole('button', { name: 'More Milk' }).click();
		await expect(quantity).toContainText('2');
		await page.getByRole('button', { name: 'More Milk' }).click();
		await expect(quantity).toContainText('3');
		await page.getByRole('button', { name: 'Less Milk' }).click();
		await expect(quantity).toContainText('2');
		await expect(page.getByRole('button', { name: 'Less apples' })).toBeDisabled();

		// A click inside the dialog (also on its edge) keeps it; outside closes it.
		const dialog = page.getByRole('dialog');
		await page.getByRole('button', { name: 'Milk', exact: true }).click();
		await expect(dialog).toBeVisible();
		// No field has focus, so a phone keyboard stays closed.
		await expect(dialog).toBeFocused();
		await dialog.click({ position: { x: 4, y: 4 } });
		await expect(dialog).toBeVisible();
		await page.mouse.click(4, 4);
		await expect(dialog).toBeHidden();

		// Edit: a duplicate name is refused; name, notes and quantity save together.
		await page.getByRole('button', { name: 'Milk', exact: true }).click();
		await expect(dialog.getByLabel('Item Name')).toHaveValue('Milk');
		await dialog.getByLabel('Item Name').fill('Apples');
		await dialog.getByRole('button', { name: 'Save' }).click();
		await expect(page.getByText("'Apples' already exists")).toBeVisible();
		await expect(dialog).toBeVisible();
		await dialog.getByLabel('Item Name').fill('Oat Milk');
		await dialog.getByLabel('Description / Notes').fill('lactose free');
		await dialog.getByRole('button', { name: 'More' }).click();
		await expect(dialog.locator('output')).toHaveText('3');
		await dialog.getByRole('button', { name: 'Save' }).click();
		await expect(dialog).toBeHidden();
		await expect(page.getByRole('group', { name: 'Quantity of Oat Milk' })).toContainText('3');
		await expect(page.getByRole('button', { name: 'Oat Milk (has notes)' })).toBeVisible();

		// Delete with Undo.
		await page.getByRole('button', { name: 'Delete bread' }).click();
		await expect(page.getByText('Deleted bread')).toBeVisible();
		await expect(itemNames(page)).toHaveText(['apples', /^Oat Milk/]);
		await page
			.locator('.toast', { hasText: 'Deleted bread' })
			.getByRole('button', { name: 'Undo' })
			.click();
		await expect(page.getByText('Restored bread')).toBeVisible();
		await expect(itemNames(page)).toHaveText(['apples', 'bread', /^Oat Milk/]);

		// Without the stepper, a quantity of 2 or more shows as "x3" for everyone.
		const showQuantities = page.getByRole('switch', { name: 'Show quantities' });
		await showQuantities.uncheck();
		await expect(page.getByRole('group', { name: 'Quantity of Oat Milk' })).toBeHidden();
		await expect(page.getByRole('button', { name: /^Oat Milk/ })).toContainText('×3');
		await expect(page.getByRole('button', { name: 'apples', exact: true })).not.toContainText('×');

		// "Show quantities" is saved in this browser, so it survives a reload.
		await showQuantities.check();
		await page.reload();
		await expect(page.getByRole('group', { name: 'Quantity of Oat Milk' })).toContainText('3');

		expect(
			server.query(
				"SELECT name, quantity, COALESCE(description, ''), done FROM items ORDER BY name COLLATE NOCASE"
			)
		).toEqual([
			['apples', 1, '', 0],
			['bread', 1, '', 0],
			['Oat Milk', 3, 'lactose free', 0]
		]);
	}
);

test('description and tag save together', async ({ server, openSession }) => {
	// A settled tag write must not make the open description edit stale.
	const page = await openSession('combined-edit', PHONE);
	await apiSignIn(page, server);
	await openList(page, (await apiSeed(page, server, { Groceries: [] })).Groceries, 'Groceries');
	await addListTag(page, 'Shop');

	for (const name of ['existing', 'new']) {
		await addItem(page, name);
		if (name === 'existing') {
			await page.reload();
		}
		await page.getByRole('button', { name: name, exact: true }).click();
		const dialog = page.getByRole('dialog', { name: 'Edit Item' });
		await dialog.getByLabel('Description / Notes').fill('Keep cold');
		const tagResponsePromise = page.waitForResponse(savedOp);
		await dialog.getByRole('button', { name: 'Shop', exact: true }).click();
		const tagResponse = await tagResponsePromise;
		expect((await tagResponse.json()).status).toBe('applied');
		await expect(dialog.getByLabel('Description / Notes')).toHaveValue('Keep cold');
		await expect(dialog.getByRole('button', { name: 'Save' })).toBeEnabled();
		const editResponsePromise = page.waitForResponse(savedOp);
		await dialog.getByRole('button', { name: 'Save' }).click();
		const editResponse = await editResponsePromise;
		expect((await editResponse.json()).status).toBe('applied');
		await expect(dialog).toBeHidden();
		await page.reload();
		await page.getByRole('button', { name: `${name} (has notes)` }).click();
		await expect(dialog.getByLabel('Description / Notes')).toHaveValue('Keep cold');
		await expect(dialog.getByRole('button', { name: 'Shop', exact: true })).toHaveAttribute(
			'aria-pressed',
			'true'
		);
		await dialog.getByRole('button', { name: 'Cancel' }).click();
	}

	expect(server.query('SELECT description FROM items ORDER BY name')).toEqual([
		['Keep cold'],
		['Keep cold']
	]);
});

test('tags filter and hide done', async ({ server, openSession }) => {
	const page = await openSession('phone', PHONE);
	await apiSignIn(page, server);
	await openList(page, (await apiSeed(page, server, { Groceries: [] })).Groceries, 'Groceries');
	for (const name of ['milk', 'bread', 'apples', 'eggs']) {
		await addItem(page, name);
	}
	await expect(itemNames(page)).toHaveCount(4);

	// Add two list tags in Options mode.
	await addListTag(page, ' Market ');
	await addListTag(page, 'Lidl');
	const chips = page.getByRole('list', { name: 'Tags' });
	await expect(chips.getByRole('button', { name: /^(Lidl|Market)$/ })).toHaveText([
		'Lidl',
		'Market'
	]);

	// Tag items with the round letter buttons.
	const milkLidl = page.getByRole('button', { name: 'Lidl tag for milk' });
	await expect(milkLidl).toHaveAttribute('aria-pressed', 'false');
	await milkLidl.click();
	await expect(milkLidl).toHaveAttribute('aria-pressed', 'true');
	await page.getByRole('button', { name: 'Lidl tag for eggs' }).click();
	await expect(page.getByRole('button', { name: 'Lidl tag for eggs' })).toHaveAttribute(
		'aria-pressed',
		'true'
	);
	// A third tag, on bread only: no item has both Lidl and Bakery.
	await addListTag(page, 'Bakery');
	await expect(chips.getByRole('button', { name: 'Bakery', exact: true })).toBeVisible();
	await page.getByRole('button', { name: 'Market tag for milk' }).click();
	await page.getByRole('button', { name: 'Market tag for bread' }).click();
	await page.getByRole('button', { name: 'Bakery tag for bread' }).click();

	// Several chips filter together: an item needs every chosen tag.
	await page.getByRole('button', { name: 'Done' }).click();
	const lidl = chips.getByRole('button', { name: 'Lidl', exact: true });
	const market = chips.getByRole('button', { name: 'Market', exact: true });
	const bakery = chips.getByRole('button', { name: 'Bakery', exact: true });
	const noMatch = page.getByText('No items match all selected tags.');
	await dismissToasts(page);
	await lidl.click();
	await expect(lidl).toHaveAttribute('aria-pressed', 'true');
	await expect(itemNames(page)).toHaveText(['eggs', 'milk']);
	// Lidl and Bakery: no item has both, so a message shows under the list.
	await bakery.click();
	await expect(itemNames(page)).toHaveCount(0);
	await expect(noMatch).toBeVisible();
	await bakery.click();
	await expect(noMatch).toHaveCount(0);
	// Lidl and Market: only milk has both.
	await market.click();
	await expect(market).toHaveAttribute('aria-pressed', 'true');
	await expect(itemNames(page)).toHaveText(['milk']);
	// Tap Lidl off: the items with Market stay.
	await lidl.click();
	await expect(lidl).toHaveAttribute('aria-pressed', 'false');
	await expect(itemNames(page)).toHaveText(['bread', 'milk']);
	// Tap Market off: show everything.
	await market.click();
	await expect(itemNames(page)).toHaveCount(4);

	// Delete a tag with Undo; item tags come back with it.
	await page.getByRole('button', { name: 'Options' }).click();
	await chips.getByRole('button', { name: 'Lidl', exact: true }).click();
	await page
		.getByRole('dialog', { name: 'Edit Tag' })
		.getByRole('button', { name: 'Delete tag' })
		.click();
	await expect(page.getByText('Deleted tag Lidl')).toBeVisible();
	await expect(page.getByRole('button', { name: 'Lidl tag for milk' })).toHaveCount(0);
	await page.getByRole('button', { name: 'Undo' }).click();
	await expect(page.getByText('Restored tag Lidl')).toBeVisible();
	await expect(page.getByRole('button', { name: 'Lidl tag for milk' })).toHaveAttribute(
		'aria-pressed',
		'true'
	);

	// An exact duplicate warns; another letter case is a new tag.
	await page.getByRole('button', { name: 'Tags' }).click();
	const tagsDialog = page.getByRole('dialog', { name: 'Tags' });
	const field = tagsDialog.getByLabel('Add tag');
	await field.fill('Lidl');
	await field.press('Enter');
	await expect(page.getByText("'Lidl' is already a tag")).toBeVisible();
	await expect(field).toHaveValue('');
	await field.fill('lidl');
	await field.press('Enter');
	await tagsDialog.getByRole('button', { name: 'Close' }).click();
	await expect(chips.getByRole('button', { name: 'lidl', exact: true })).toBeVisible();

	// Hide-done "All": checked items disappear; switching it off shows them.
	const hide = page.getByRole('switch', { name: 'Hide checked-off items' });
	await expect(hide).not.toBeChecked();
	const savedPromise = page.waitForResponse(savedOp);
	await page.getByRole('checkbox', { name: 'apples' }).check();
	await savedPromise;
	await expect(page.getByRole('checkbox', { name: 'apples' })).toBeChecked();
	// The switch updates the screen at once and saves in the background.
	// Wait for the save before reloading, or the reload can cancel it.
	await dismissToasts(page);
	const saved2Promise = page.waitForResponse(savedOp);
	await hide.check();
	await saved2Promise;
	await expect(page.getByRole('radio', { name: 'All' })).toBeChecked();
	await expect(itemNames(page)).toHaveText(['bread', 'eggs', 'milk']);
	// The reload can cancel the live changes poll; WebKit reports that.
	pageState(page).expectsReloadCancel = true;
	await page.reload();
	await expect(itemNames(page)).toHaveText(['bread', 'eggs', 'milk']);
	await page.getByRole('button', { name: 'Options' }).click();
	await page.getByRole('switch', { name: 'Hide checked-off items' }).uncheck();
	await expect(itemNames(page)).toHaveText(['bread', 'eggs', 'milk', 'apples']);

	// The page shows a change before the server answers it.
	await waitUntil(
		page,
		() => isDeepStrictEqual(server.query('SELECT hide_done_mode FROM lists'), [['off']]),
		'hide-done mode not saved'
	);
	const [[tags, mode]] = server.query('SELECT list_tags, hide_done_mode FROM lists');
	expect(JSON.parse(tags).toSorted()).toEqual(['Bakery', 'Lidl', 'Market', 'lidl']);
	expect(mode).toBe('off');
});

test('suggestions rank by add count and scroll', async ({ server, openSession }) => {
	const page = await openSession('phone', PHONE);
	await apiSignIn(page, server);
	await openList(page, (await apiSeed(page, server, { Groceries: [] })).Groceries, 'Groceries');
	for (const name of ['tea a', 'tea b', 'tea c', 'tea d', 'tea e']) {
		await addItem(page, name);
	}
	// Adding a checked item again raises its count, so it ranks first.
	await page.getByRole('checkbox', { name: 'tea e' }).check();
	await addItem(page, 'tea e');

	const field = page.getByLabel('Add or Search');
	await field.fill('tea');
	const suggestions = page.getByRole('listbox', { name: 'Suggestions' });
	const options = suggestions.getByRole('option');
	await expect(options).toHaveText(['tea e 2×', 'tea a 1×', 'tea b 1×', 'tea c 1×', 'tea d 1×']);

	// About three show at once; the rest scroll inside the popup.
	expect(await suggestions.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
	await expect(options.last()).not.toBeInViewport();

	// Up wraps to the last option and scrolls it into view.
	await field.press('ArrowUp');
	await expect(options.last()).toHaveAttribute('aria-selected', 'true');
	await expect(options.last()).toBeInViewport();
	await expect(field).toBeFocused();
});

test('an item opened before the server answered its add can be saved', async ({
	server,
	openSession
}) => {
	const page = await openSession('phone', PHONE);
	await apiSignIn(page, server);
	const { Groceries: url } = await apiSeed(page, server, { Groceries: [] });
	await openList(page, url, 'Groceries');

	// A slow connection: the server has the item, but its answer is still on the way.
	let answer = () => {};
	const held = new Promise<void>((resolve) => (answer = resolve));
	await page.route('**/ops', async (route) => {
		if (!route.request().postData()?.includes('item.add')) return route.continue();
		const response = await route.fetch();
		await held;
		await route.fulfill({ response });
	});
	await page.getByLabel('Add or Search').fill('eggs');
	await page.getByLabel('Add or Search').press('Enter');
	await page.getByRole('button', { name: /^eggs/ }).click();
	const dialog = page.getByRole('dialog');
	await dialog.getByLabel('Description / Notes').fill('free range');

	// The answer and the refreshed list arrive while the dialog is open.
	const refreshed = page.waitForResponse((response) => response.url().includes('/changes'));
	answer();
	await refreshed;
	await waitForApiIdle(page);
	await dialog.getByRole('button', { name: 'Save' }).click();
	await expect(dialog).toBeHidden();
	expect(server.query("SELECT description FROM items WHERE name = 'eggs'")).toEqual([
		['free range']
	]);
});

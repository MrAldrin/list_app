/** Svelte live updates: two phones, deletes and revoked access. */
import {
	DESKTOP,
	PHONE,
	addItem,
	addListTag,
	apiSeed,
	apiSignIn,
	createList,
	dismissToasts,
	holdLiveUpdates,
	itemNames,
	openList,
	roomAppUrl,
	signIn,
	waitForLiveStream
} from './support/app';
import { expect, test } from './support/fixtures';

test(
	'two phones see each others changes',
	{ tag: ['@all-engines', '@core'] },
	async ({ server, openSession }) => {
		const phoneA = await openSession('phone-a', PHONE);
		const phoneB = await openSession('phone-b', PHONE);
		await signIn(phoneA, server);
		await signIn(phoneB, server);

		// A new list appears on the other phone's room page.
		const listUrl = await createList(phoneB, 'Groceries');
		await phoneA.getByRole('link', { name: 'Groceries' }).click();
		await expect(phoneA).toHaveURL(listUrl);

		// Items, checks and tags go both ways.
		await addItem(phoneB, 'milk');
		await expect(itemNames(phoneA)).toHaveText(['milk']);
		await phoneA.getByRole('checkbox', { name: 'milk' }).check();
		await expect(phoneB.getByRole('checkbox', { name: 'milk' })).toBeChecked();
		await addListTag(phoneA, 'Lidl');
		await expect(phoneB.getByRole('button', { name: 'Lidl tag for milk' })).toBeVisible();

		// A list rename shows on the open list page.
		await phoneB.goto(roomAppUrl(server));
		await phoneB.getByRole('button', { name: 'Rename Groceries' }).click();
		await phoneB.getByLabel('List Name').fill('Food');
		await phoneB.getByLabel('List Name').press('Enter');
		await expect(phoneA.getByRole('heading', { name: 'Food' })).toBeVisible();
	}
);

test('suggestion highlight tracks live item name', async ({ server, openSession }) => {
	const phoneA = await openSession('phone-a', PHONE);
	const phoneB = await openSession('phone-b', PHONE);
	await signIn(phoneA, server);
	await apiSignIn(phoneB, server);
	const listUrl = (await apiSeed(phoneB, server, { Groceries: [] })).Groceries;
	await openList(phoneB, listUrl, 'Groceries');
	await phoneA.getByRole('link', { name: 'Groceries' }).click();
	await expect(phoneA).toHaveURL(listUrl);

	await addItem(phoneB, 'alpha');
	const field = phoneA.getByLabel('Add or Search');
	await field.fill('a');
	const alpha = phoneA.getByRole('option', { name: 'alpha' });
	await field.press('ArrowDown');
	await expect(alpha).toHaveAttribute('aria-selected', 'true');

	// A live suggestion sorted ahead of alpha must not take its selection.
	await dismissToasts(phoneB);
	await phoneB.getByRole('checkbox', { name: 'alpha' }).check();
	await expect(phoneA.getByRole('checkbox', { name: 'alpha' })).toBeChecked();
	await addItem(phoneB, 'aardvark');
	await dismissToasts(phoneB);
	await phoneB.getByRole('checkbox', { name: 'aardvark' }).check();
	const aardvark = phoneA.getByRole('option', { name: 'aardvark' });
	await expect(aardvark).toBeVisible();
	await expect(alpha).toHaveAttribute('aria-selected', 'true');
	await expect(field).toHaveAttribute('aria-activedescendant', (await alpha.getAttribute('id'))!);

	await field.press('Enter');
	await expect(phoneA.getByRole('checkbox', { name: 'alpha' })).not.toBeChecked();
	await expect(phoneA.getByRole('checkbox', { name: 'aardvark' })).toBeChecked();
	await expect(field).toHaveValue('');

	// Removing the highlighted name clears it; reintroducing that name does not
	// silently restore a choice for the unchanged typed text.
	// Restoring alpha raised its add count, so it now ranks first.
	await field.fill('a');
	await field.press('ArrowDown');
	await expect(alpha).toHaveAttribute('aria-selected', 'true');
	await phoneB.getByRole('button', { name: 'alpha', exact: true }).click();
	const dialog = phoneB.getByRole('dialog');
	await dialog.getByLabel('Item Name').fill('zebra');
	await dialog.getByRole('button', { name: 'Save' }).click();
	await expect(phoneA.getByRole('button', { name: 'zebra', exact: true })).toBeVisible();
	await expect(phoneA.getByRole('option', { name: 'alpha' })).toHaveCount(0);

	await phoneB.getByRole('button', { name: 'zebra', exact: true }).click();
	await dialog.getByLabel('Item Name').fill('alpha');
	await dialog.getByRole('button', { name: 'Save' }).click();
	await expect(alpha).toBeVisible();
	await expect(alpha).toHaveAttribute('aria-selected', 'false');
	await expect(field).not.toHaveAttribute('aria-activedescendant', /.+/);
	await field.press('Enter');
	await expect(phoneA.getByText('Added a', { exact: true })).toBeVisible();
});

test('list deleted while open', async ({ server, openSession }) => {
	const viewer = await openSession('viewer', PHONE);
	const deleter = await openSession('deleter', PHONE);
	await apiSignIn(viewer, server);
	await openList(
		viewer,
		(await apiSeed(viewer, server, { Groceries: ['milk'] })).Groceries,
		'Groceries'
	);
	await signIn(deleter, server);

	await deleter.getByRole('button', { name: 'Delete Groceries' }).click();
	await deleter.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
	await expect(viewer.getByText('This list was deleted.')).toBeVisible();
	await viewer.getByRole('link', { name: 'Back to room' }).click();
	await expect(viewer).toHaveURL(roomAppUrl(server));
	await expect(viewer.getByText('No lists yet. Create your first one!')).toBeVisible();
});

test('password change revokes open pages', { tag: '@core' }, async ({ server, openSession }) => {
	const roomPage = await openSession('room-page', PHONE);
	const listPage = await openSession('list-page', PHONE);
	const desktop = await openSession('desktop', DESKTOP);
	await signIn(roomPage, server);
	await createList(roomPage, 'Groceries');
	await roomPage.goBack();
	await signIn(listPage, server);
	await listPage.getByRole('link', { name: 'Groceries' }).click();
	await expect(listPage.getByRole('heading', { name: 'Groceries' })).toBeVisible();

	// Change the password on another device: both open pages lose access live.
	await signIn(desktop, server);
	await desktop.getByRole('button', { name: 'Room menu' }).click();
	await desktop.getByRole('button', { name: 'Change Password' }).click();
	await desktop.getByLabel('Current Password').fill(server.password);
	await desktop.getByLabel('New Password').fill('new-room-password');
	await desktop.getByRole('button', { name: 'Change' }).click();
	await expect(roomPage.getByLabel('Room Password')).toBeVisible();
	await expect(listPage.getByLabel('Room Password')).toBeVisible();

	// The old password no longer works; the new one does.
	await roomPage.getByLabel('Room Password').fill(server.password);
	await roomPage.getByLabel('Room Password').press('Enter');
	await expect(roomPage.getByRole('alert')).toHaveText('Wrong room or password.');
	await roomPage.getByLabel('Room Password').fill('new-room-password');
	await roomPage.getByLabel('Room Password').press('Enter');
	await expect(roomPage.getByRole('link', { name: 'Groceries' })).toBeVisible();
});

test('rename saved after a password change changes nothing', async ({ server, openSession }) => {
	// Playwright's WebKit ignores page.route for requests from a page that the
	// app's service worker controls, so the stream would connect. The worker
	// does not answer API requests; blocking it only makes the route work.
	const stale = await openSession('stale', { serviceWorkers: 'block', ...PHONE });
	const other = await openSession('other', PHONE);
	// The live stream never connects, so the page misses the password change.
	await holdLiveUpdates(stale);
	await apiSignIn(stale, server);
	await openList(stale, (await apiSeed(stale, server, { Groceries: [] })).Groceries, 'Groceries');
	await waitForLiveStream(stale);
	await stale.goto(roomAppUrl(server));
	await stale.getByRole('button', { name: 'Rename Groceries' }).click();
	await stale.getByLabel('List Name').fill('forbidden rename');

	await signIn(other, server);
	await other.getByRole('button', { name: 'Room menu' }).click();
	await other.getByRole('button', { name: 'Change Password' }).click();
	await other.getByLabel('Current Password').fill(server.password);
	await other.getByLabel('New Password').fill('new-room-password');
	await other.getByRole('button', { name: 'Change' }).click();
	await expect(other.getByText('Password changed successfully')).toBeVisible();

	// Save from the dialog that stayed open: refused, and the page signs out.
	const answerPromise = stale.waitForResponse(/\/api\/v1\/rooms\/.*\/ops$/);
	await stale.getByRole('button', { name: 'Save' }).click();
	const answer = await answerPromise;
	expect(answer.status()).toBe(401);
	await expect(stale.getByLabel('Room Password')).toBeVisible();
	expect(server.query('SELECT name FROM lists')).toEqual([['Groceries']]);
});

test('tag deleted elsewhere stops filtering', async ({ server, openSession }) => {
	const phoneA = await openSession('phone-a', PHONE);
	const phoneB = await openSession('phone-b', PHONE);
	await signIn(phoneA, server);
	await signIn(phoneB, server);
	const listUrl = await createList(phoneA, 'Groceries');
	for (const name of ['milk', 'bread']) {
		await addItem(phoneA, name);
	}
	await addListTag(phoneA, 'Lidl');
	await phoneA.getByRole('button', { name: 'Lidl tag for milk' }).click();
	await phoneA.getByRole('button', { name: 'Done' }).click();

	// Phone A filters by the tag.
	const chips = phoneA.getByRole('list', { name: 'Tags' });
	await dismissToasts(phoneA);
	await chips.getByRole('button', { name: 'Lidl', exact: true }).click();
	await expect(itemNames(phoneA)).toHaveText(['milk']);

	// Phone B deletes the tag: phone A shows every item again.
	await phoneB.goto(listUrl);
	await phoneB.getByRole('button', { name: 'Options' }).click();
	await phoneB.locator('ul.chips').getByRole('button', { name: 'Lidl', exact: true }).click();
	await phoneB
		.getByRole('dialog', { name: 'Edit Tag' })
		.getByRole('button', { name: 'Delete tag' })
		.click();
	const deleted = phoneB.locator('.toast', { hasText: 'Deleted tag Lidl' });
	await expect(deleted).toBeVisible();
	await expect(chips.getByRole('button', { name: 'Lidl', exact: true })).toHaveCount(0);
	await expect(itemNames(phoneA)).toHaveText(['bread', 'milk']);
	await deleted.getByRole('button', { name: 'Undo' }).click();
	await expect(phoneB.getByText('Restored tag Lidl', { exact: true })).toBeVisible();
	await expect(phoneB.getByRole('button', { name: 'Lidl tag for milk' })).toBeVisible();
	await expect(chips.getByRole('button', { name: 'Lidl', exact: true })).toBeVisible();
});

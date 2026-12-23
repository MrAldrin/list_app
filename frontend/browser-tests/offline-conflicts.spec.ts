/**
 * Waiting, refused and conflicting changes: the Not saved list, access gone, marks and hints.
 *
 * Offline is simulated by failing every API call (`goOffline`), as in
 * offline-reconnect.spec.ts. A second browser context is "another device".
 */
import { isDeepStrictEqual } from 'node:util';
import type { Page, Request } from '@playwright/test';
import {
	NO_WORKER,
	SLOW,
	addItem,
	apiSignIn,
	dismissToasts,
	goOnline,
	itemNames,
	memberWithList,
	viewOffline,
	waitForStoredChanges,
	waitUntil
} from './support/app';
import { expect, test } from './support/fixtures';
import { waitForApiIdle } from './support/sessions';

const NEW_PASSWORD = 'new-room-password';

function itemRow(page: Page, name: string) {
	return page.locator('ul.items > li', { has: page.getByRole('checkbox', { name: name }) });
}

async function makeFirstQueueEntryOld(page: Page, roomSlug: string): Promise<void> {
	await page.evaluate(async (slug) => {
		const db = await new Promise<IDBDatabase>((resolve, reject) => {
			const request = indexedDB.open('listr-queue', 1);
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => reject(request.error);
		});
		let record: { entries?: { at: string }[] } | undefined;
		for (let attempt = 0; attempt < 100; attempt += 1) {
			const tx = db.transaction('queue', 'readonly');
			record = await new Promise<typeof record>((resolve, reject) => {
				const request = tx.objectStore('queue').get(`room:${slug}`);
				request.onsuccess = () => resolve(request.result);
				request.onerror = () => reject(request.error);
			});
			if (record?.entries?.length) break;
			await new Promise((resolve) => setTimeout(resolve, 10));
		}
		if (!record?.entries?.length) throw new Error('the room queue was not stored');
		const tx = db.transaction('queue', 'readwrite');
		record.entries[0].at = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString();
		tx.objectStore('queue').put(record);
		await new Promise<void>((resolve, reject) => {
			tx.oncomplete = () => resolve();
			tx.onerror = () => reject(tx.error);
			tx.onabort = () => reject(tx.error);
		});
		db.close();
	}, roomSlug);
}

test(
	'refused tick is listed and save mine anyway applies',
	{ tag: ['@all-engines', '@core'] },
	async ({ server, openSession }) => {
		// A ticks offline; B edits the item; A's tick is refused, then re-sent as a new change.
		const [phone, url] = await memberWithList(openSession, server, 'phone-a');
		await viewOffline(phone, url);
		await phone.getByRole('checkbox', { name: 'milk' }).check();
		await expect(itemRow(phone, 'milk').getByRole('img', { name: 'Not sent yet' })).toBeVisible();

		const other = await openSession('device-b', NO_WORKER);
		await apiSignIn(other, server);
		await other.goto(url);
		await expect(other.getByRole('checkbox', { name: 'milk' })).toBeVisible();
		await other.getByRole('button', { name: 'milk', exact: true }).click();
		let dialog = other.getByRole('dialog');
		await dialog.getByLabel('Description / Notes').fill('2 litres');
		await dialog.getByRole('button', { name: 'Save' }).click();
		await expect(dialog).toHaveCount(0);
		await waitUntil(
			other,
			() =>
				isDeepStrictEqual(server.query("SELECT description FROM items WHERE name = 'milk'"), [
					['2 litres']
				]),
			"the other device's edit did not reach the server"
		);

		await goOnline(phone);
		await expect(phone.getByText('1 change was not saved')).toBeVisible(SLOW);
		const retriedPosts: string[] = [];
		phone.on('request', (request) => {
			if (request.method() === 'POST' && request.url().includes('/ops'))
				retriedPosts.push(request.url());
		});
		await phone.reload();
		await expect(phone.getByText('1 change was not saved')).toBeVisible(SLOW);
		// Kept: the check is that no retry POST starts. Nothing visible marks that,
		// so this window is the only signal.
		await phone.waitForTimeout(300);
		expect(retriedPosts).toEqual([]);
		await phone.getByRole('button', { name: 'Review' }).click();
		dialog = phone.getByRole('dialog');
		await expect(dialog.getByText("Tick 'milk': someone else changed it meanwhile.")).toBeVisible();
		await dialog.getByRole('button', { name: 'Save mine anyway', exact: true }).click();

		// The sheet closes when nothing is left, and the change is on the server.
		await expect(phone.getByRole('dialog')).toHaveCount(0);
		await expect(phone.getByText('was not saved')).toHaveCount(0);
		await waitUntil(
			phone,
			() => isDeepStrictEqual(server.query("SELECT done FROM items WHERE name = 'milk'"), [[1]]),
			'the saved tick did not reach the server',
			20_000
		);
		await expect(itemRow(phone, 'milk').getByRole('img', { name: 'Not sent yet' })).toHaveCount(0);
		await expect(phone.getByRole('checkbox', { name: 'milk' })).toBeChecked();
	}
);

test('edit of an item another device deleted is listed and dismissed', async ({
	server,
	openSession
}) => {
	const [phone, url] = await memberWithList(openSession, server, 'phone-b');
	await viewOffline(phone, url);
	await phone.getByRole('button', { name: 'milk', exact: true }).click();
	let dialog = phone.getByRole('dialog');
	await dialog.getByLabel('Item Name').fill('whole milk');
	await dialog.getByRole('button', { name: 'Save' }).click();
	await expect(dialog).toHaveCount(0);
	await expect(itemRow(phone, 'whole milk')).toBeVisible();

	const other = await openSession('device-b2', NO_WORKER);
	await apiSignIn(other, server);
	await other.goto(url);
	await other.getByRole('button', { name: 'Options' }).click();
	await other.getByRole('button', { name: 'Delete milk', exact: true }).click();
	await expect(itemNames(other)).toHaveText(['bread']);

	await goOnline(phone);
	await expect(phone.getByText('1 change was not saved')).toBeVisible(SLOW);
	await phone.getByRole('button', { name: 'Review' }).click();
	dialog = phone.getByRole('dialog');
	await expect(dialog.getByText("Edit 'milk': it was deleted by someone else.")).toBeVisible();
	await expect(dialog.getByRole('button', { name: 'Save mine anyway' })).toHaveCount(0);
	await dialog.getByText('Dismiss', { exact: true }).click();
	await expect(dialog).toHaveCount(0);
	await expect(phone.getByText('was not saved')).toHaveCount(0);
	expect(server.query("SELECT count(*) FROM items WHERE name = 'milk'")).toEqual([[0]]);
});

for (const choice of ['send', 'discard'] as const) {
	test(
		`password reset holds edits after sign in and reload (${choice})`,
		{ tag: ['@all-engines', '@core'] },
		async ({ server, openSession }) => {
			// Reset on another device. A new cookie is not permission to drain the queue.
			const [phone, url] = await memberWithList(openSession, server, 'queued-phone');
			await waitForApiIdle(phone);
			await viewOffline(phone, url);
			await addItem(phone, 'eggs');
			await addItem(phone, 'apples');
			await expect(itemNames(phone)).toHaveText(['apples', 'bread', 'eggs', 'milk']);
			await waitForStoredChanges(phone, 2);

			const admin: Page = await openSession('admin-resetter', NO_WORKER);
			const headers = { Origin: server.url };
			expect(
				(
					await admin.request.post(`${server.url}/api/v1/admin/session`, {
						data: { password: server.password },
						headers: headers
					})
				).ok()
			).toBe(true);
			const reset = await admin.request.post(
				`${server.url}/api/v1/admin/rooms/${server.roomSlug}/password`,
				{ data: { new_password: NEW_PASSWORD }, headers: headers }
			);
			expect(reset.status(), await reset.text()).toBe(200);

			const sends: string[] = [];

			function recordSend(request: Request): void {
				if (request.method() === 'POST' && request.url().endsWith('/ops')) {
					sends.push(request.postDataJSON().name);
				}
			}

			phone.on('request', recordSend);
			await goOnline(phone);
			await expect(phone.getByText("2 changes can't be sent.")).toBeVisible(SLOW);
			await expect(itemNames(phone)).toHaveCount(0);
			await phone.getByLabel('Room Password').fill(NEW_PASSWORD);
			const savedPromise = phone.waitForResponse(
				(response) => response.url().endsWith('/events') && response.ok()
			);
			await phone.getByRole('button', { name: 'Enter' }).click();
			await savedPromise;

			const held = phone.getByText("2 changes are held in this room's queue on this device.");
			await expect(held).toBeVisible(SLOW);
			await waitForApiIdle(phone);
			await phone.reload();
			await expect(held).toBeVisible(SLOW);
			await expect(itemNames(phone)).toHaveText(['apples', 'bread', 'eggs', 'milk']);
			const before = [['milk'], ['bread']];
			expect(sends).toEqual([]);
			expect(server.query('SELECT name FROM items ORDER BY id')).toEqual(before);

			await phone.getByRole('button', { name: 'Review' }).click();
			const dialog = phone.getByRole('dialog');
			await expect(dialog.getByText('Changes held until you choose')).toBeVisible();
			if (choice === 'send') {
				await dialog.getByRole('button', { name: 'Send changes' }).click();
				await waitUntil(
					phone,
					() =>
						isDeepStrictEqual(server.query('SELECT name FROM items ORDER BY id'), [
							...before,
							['eggs'],
							['apples']
						]),
					'the two held edits were not applied in queue order'
				);
				expect(sends).toEqual(['eggs', 'apples']);
			} else {
				await dialog.getByRole('button', { name: 'Discard', exact: true }).first().click();
				await dialog.getByRole('button', { name: 'Discard', exact: true }).click();
				await waitForStoredChanges(phone, 0);
				await expect(itemNames(phone)).toHaveText(['bread', 'milk']);
				await waitForApiIdle(phone);
				await phone.reload();
				await expect(itemNames(phone)).toHaveText(['bread', 'milk']);
				expect(sends).toEqual([]);
				expect(server.query('SELECT name FROM items ORDER BY id')).toEqual(before);
			}
		}
	);
}

test('unsent marks and connection hints while offline', async ({ server, openSession }) => {
	const [phone, url] = await memberWithList(openSession, server, 'phone-d');
	await viewOffline(phone, url);
	await phone.getByRole('checkbox', { name: 'milk' }).check();
	await expect(itemRow(phone, 'milk').getByRole('img', { name: 'Not sent yet' })).toBeVisible();
	await expect(itemRow(phone, 'bread').getByRole('img', { name: 'Not sent yet' })).toHaveCount(0);

	await dismissToasts(phone);
	await phone.getByRole('button', { name: 'List menu' }).click();
	await expect(phone.getByText('Needs a connection')).toBeVisible();
	const described = await phone
		.getByRole('button', { name: 'Share List' })
		.getAttribute('aria-describedby');
	expect(described).toBeTruthy();
	await expect(phone.locator(`[id='${described}']`)).toHaveText('Needs a connection');
	await phone.keyboard.press('Escape');

	await goOnline(phone);
	await expect(itemRow(phone, 'milk').getByRole('img', { name: 'Not sent yet' })).toHaveCount(0, {
		timeout: 20_000
	});
	await waitUntil(
		phone,
		() => isDeepStrictEqual(server.query("SELECT done FROM items WHERE name = 'milk'"), [[1]]),
		'the offline tick did not reach the server',
		20_000
	);
});

test(
	'sign out with waiting changes asks first',
	{ tag: '@core' },
	async ({ server, openSession }) => {
		const [phone, url] = await memberWithList(openSession, server, 'phone-e');
		await viewOffline(phone, url);
		await phone.getByRole('checkbox', { name: 'milk' }).check();
		await expect(itemRow(phone, 'milk').getByRole('img', { name: 'Not sent yet' })).toBeVisible();
		await makeFirstQueueEntryOld(phone, server.roomSlug);
		await phone.reload();
		await expect(phone.getByText('Offline — 1 change waiting to be sent.')).toBeVisible();
		await phone.getByRole('button', { name: 'Review' }).click();
		const oldDialog = phone.getByRole('dialog');
		await expect(oldDialog.getByText('Old changes not sent yet')).toBeVisible();
		await expect(
			oldDialog.getByText(
				"These are in this room's queue on this device and were made more than 30 days ago. The server may no longer remember an earlier answer, so sending could apply them twice. They are sent only when you choose."
			)
		).toBeVisible();
		await phone.keyboard.press('Escape');
		await expect(phone.getByRole('dialog')).toHaveCount(0);
		// In-app navigation, not a reload: the waiting change stays on this page.
		await phone.getByRole('link', { name: 'Back to room' }).click();
		await expect(phone.getByRole('button', { name: 'Add New List' })).toBeVisible();
		await expect(phone.getByText('1 change waiting to be sent.')).toBeVisible();

		await phone.getByRole('button', { name: 'Room menu' }).click();
		await phone.getByRole('button', { name: 'Log out' }).click();
		let dialog = phone.getByRole('dialog');
		await expect(
			dialog.getByText(
				"1 waiting change in this room's queue on this device will be held after sign-out."
			)
		).toBeVisible();
		await expect(
			dialog.getByText(
				'After sign-in, choose Send or Discard. Changes older than 30 days need a separate send choice.'
			)
		).toBeVisible();
		await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
		await expect(phone.getByRole('dialog')).toHaveCount(0);
		await expect(phone.getByRole('button', { name: 'Add New List' })).toBeVisible();

		await phone.getByRole('button', { name: 'Room menu' }).click();
		await phone.getByRole('button', { name: 'Log out' }).click();
		await phone.getByRole('dialog').getByRole('button', { name: 'Sign out', exact: true }).click();
		await expect(phone.getByLabel('Room Password')).toBeVisible(SLOW);
		await expect(phone.getByText("1 change can't be sent")).toBeVisible(SLOW);
		await goOnline(phone);
		await phone.getByLabel('Room Password').fill(server.password);
		await phone.getByRole('button', { name: 'Enter' }).click();
		await expect(
			phone.getByText("1 change is held in this room's queue on this device.")
		).toBeVisible(SLOW);
		expect(server.query("SELECT done FROM items WHERE name = 'milk'")).toEqual([[0]]);
		await dismissToasts(phone);
		await phone.getByRole('button', { name: 'Review' }).click();
		dialog = phone.getByRole('dialog');
		await expect(dialog.getByText('Changes held until you choose')).toBeVisible();
		await expect(
			dialog.getByText(
				"These are in this room's queue on this device. They are not sent until you choose. Changes more than 30 days old stay held and need a separate choice."
			)
		).toBeVisible();
		expect(server.query("SELECT done FROM items WHERE name = 'milk'")).toEqual([[0]]);
		await dialog.getByRole('button', { name: 'Send changes' }).click();
		await expect(dialog.getByText('Old changes not sent yet')).toBeVisible();
		await expect(
			dialog.getByText(
				"These are in this room's queue on this device and were made more than 30 days ago. The server may no longer remember an earlier answer, so sending could apply them twice. They are sent only when you choose."
			)
		).toBeVisible();
		// Kept: proves that nothing is sent before the user chooses. No UI signal
		// marks an unsent change, so this window is the only check.
		await phone.waitForTimeout(300);
		expect(server.query("SELECT done FROM items WHERE name = 'milk'")).toEqual([[0]]);
		await dialog.getByRole('button', { name: 'Send all' }).click();
		await waitUntil(
			phone,
			() => isDeepStrictEqual(server.query("SELECT done FROM items WHERE name = 'milk'"), [[1]]),
			'the explicitly approved old change did not reach the server',
			20_000
		);
	}
);

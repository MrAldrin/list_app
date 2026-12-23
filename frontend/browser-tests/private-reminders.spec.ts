/** Private settings require an explicit enrollment and stay out of the shared queue. */
import type { Locator, Route } from '@playwright/test';
import { PHONE, appUrl, createList, shareLink, signIn } from './support/app';
import { expect, test } from './support/fixtures';
import {
	CABIN_PASSWORD,
	PAUSED,
	createRoomAsAdmin,
	openSettings,
	withoutShareSheet
} from './support/steps';
import { storage } from './support/room-api';

// Paused until S3, so these run on Chromium only. When S3 enables them, choose
// engines by the rule in docs/browser-testing.md (lr-347.9.2).
test.skip(
	'enrollment settings and offline draft',
	{ tag: '@core', annotation: PAUSED },
	async ({ server, openSession }) => {
		const page = await openSession('owner', PHONE);
		await signIn(page, server);
		const requests: [string, string][] = [];
		page.on('request', (r) => {
			if (r.url().includes('/reminders/')) requests.push([r.method(), r.url()]);
		});
		const dialog = await openSettings(page);
		expect(requests.every(([method]) => method === 'GET')).toBe(true);
		expect((await page.context().cookies()).some((c) => c.name.includes('device'))).toBe(false);
		await expect(dialog.getByText('Reminder delivery is not active')).toBeVisible();
		await dialog.getByRole('button', { name: 'Enroll this device' }).click();
		await expect(dialog.getByText('Status: Active')).toBeVisible();
		expect((await page.context().cookies()).some((c) => c.name.includes('device'))).toBe(true);
		await dialog.getByLabel('Room reminder mode').selectOption('quiet');
		await dialog.getByRole('button', { name: 'Save room settings' }).click();
		await expect(dialog.getByRole('status')).toHaveText('Saved on this device.');
		await dialog.getByLabel('Room reminder mode').selectOption('daily_summary');
		await dialog.getByLabel('All-day reminder time').fill('10:15');
		await dialog.getByRole('button', { name: 'Save device settings' }).click();
		await expect(dialog.getByRole('status')).toHaveText('Saved on this device.');
		await dialog.getByLabel('Room summary time').fill('11:45');
		const before = requests.length;
		await page.context().setOffline(true);
		await expect(dialog.getByRole('button', { name: 'Save room settings' })).toBeDisabled();
		await expect(dialog.getByLabel('Room summary time')).toHaveValue('11:45');
		const queued = await page.evaluate(async () => {
			const db = await new Promise<IDBDatabase>((resolve, reject) => {
				const request = indexedDB.open('listr-queue');
				request.onsuccess = () => resolve(request.result);
				request.onerror = () => reject(request.error);
			});
			const rows = await new Promise<unknown[]>((resolve, reject) => {
				const request = db.transaction('queue').objectStore('queue').getAll();
				request.onsuccess = () => resolve(request.result);
				request.onerror = () => reject(request.error);
			});
			db.close();
			return JSON.stringify(rows);
		});
		expect(queued).not.toContain('11:45');
		expect(requests.length).toEqual(before);
		await page.context().setOffline(false);
		await expect(dialog.getByRole('button', { name: 'Save room settings' })).toBeEnabled();
		await expect(dialog.getByLabel('Room summary time')).toHaveValue('11:45');
	}
);

test.skip(
	'lost response retries same operation',
	{ annotation: PAUSED },
	async ({ server, openSession }) => {
		const page = await openSession('owner', PHONE);
		await signIn(page, server);
		const dialog = await openSettings(page);
		await dialog.getByRole('button', { name: 'Enroll this device' }).click();
		await expect(dialog.getByText('Status: Active')).toBeVisible();
		const bodies: string[] = [];

		async function loseFirstResponse(route: Route) {
			bodies.push(route.request().postData()!);
			if (bodies.length === 1) {
				const response = await route.fetch();
				expect(response.status()).toBe(200);
				await route.abort();
			} else {
				await route.continue();
			}
		}

		await page.route('**/reminders/preferences', loseFirstResponse);
		await dialog.getByLabel('Room reminder mode').selectOption('quiet');
		await dialog.getByRole('button', { name: 'Save room settings' }).click();
		await expect(dialog.getByRole('button', { name: 'Retry request' })).toBeVisible();
		await dialog.getByRole('button', { name: 'Retry request' }).click();
		await expect(dialog.getByRole('status')).toHaveText('Saved on this device.');
		expect(bodies.length).toBe(2);
		expect(bodies[0]).toEqual(bodies[1]);
		await page.unroute('**/reminders/preferences', loseFirstResponse);
	}
);

for (const [action, malformed] of [
	['room', '{'],
	['room', '{}'],
	['enroll', '{'],
	['optout', '{}'],
	['device', '{}']
] as const) {
	test.skip(
		`unusable success retries committed operation (${action}, ${malformed})`,
		{ annotation: PAUSED },
		async ({ server, openSession }) => {
			const page = await openSession('owner', PHONE);
			await signIn(page, server);
			const dialog = await openSettings(page);
			if (action !== 'enroll') {
				await dialog.getByRole('button', { name: 'Enroll this device' }).click();
				await expect(dialog.getByText('Status: Active')).toBeVisible();
			}
			const bodies: string[] = [];
			const endpoint =
				action === 'enroll'
					? 'enrollment'
					: action === 'device'
						? 'preferences/device'
						: 'preferences';
			const expectedMethod = action === 'enroll' ? 'POST' : 'PATCH';

			async function corruptFirst(route: Route) {
				if (route.request().method() !== expectedMethod) {
					await route.continue();
					return;
				}
				bodies.push(route.request().postData()!);
				if (bodies.length === 1) {
					const response = await route.fetch();
					expect(response.status()).toBe(200);
					await route.fulfill({ response: response, body: malformed });
				} else {
					await route.continue();
				}
			}

			await page.route(`**/reminders/${endpoint}`, corruptFirst);
			if (action === 'room') {
				await dialog.getByLabel('Room reminder mode').selectOption('quiet');
			}
			if (action === 'device') {
				await dialog.getByLabel('All-day reminder time').fill('13:25');
			}
			const button = {
				room: 'Save room settings',
				enroll: 'Enroll this device',
				optout: 'Opt out of this room',
				device: 'Save device settings'
			}[action];
			await dialog.getByRole('button', { name: button }).click();
			await expect(dialog.getByRole('button', { name: 'Retry request' })).toBeVisible();
			await expect(dialog.getByLabel('Room reminder mode')).toBeDisabled();
			await dialog.getByRole('button', { name: 'Retry request' }).click();
			await expect(dialog.getByRole('status')).toHaveText('Saved on this device.');
			expect(bodies.length).toBe(2);
			expect(bodies[0]).toEqual(bodies[1]);
			const opId = JSON.parse(bodies[0]).op_id;
			expect(
				server.query('SELECT COUNT(*) FROM reminder_processed_ops WHERE op_id = ?', [opId])
			).toEqual([[1]]);
			expect(server.query('SELECT COUNT(*) FROM reminder_installations')).toEqual([[1]]);
			await page.unroute(`**/reminders/${endpoint}`, corruptFirst);
		}
	);
}

test.skip(
	'body read failure after server commit',
	{ annotation: PAUSED },
	async ({ server, openSession }) => {
		const page = await openSession('owner', PHONE);
		await signIn(page, server);
		const dialog = await openSettings(page);
		await dialog.getByRole('button', { name: 'Enroll this device' }).click();
		await expect(dialog.getByText('Status: Active')).toBeVisible();
		const bodies: string[] = [];
		page.on('request', (r) => {
			if (r.method() === 'PATCH' && r.url().endsWith('/reminders/preferences'))
				bodies.push(r.postData()!);
		});
		await page.evaluate(() => {
			const real = window.fetch;
			let fail = true;
			window.fetch = (async (...args: [url: string, init?: RequestInit]) => {
				const response = await real(...args);
				if (fail && args[0].endsWith('/reminders/preferences') && args[1]?.method === 'PATCH') {
					fail = false;
					Object.defineProperty(response, 'json', {
						value: async () => {
							throw new TypeError('body stream failed');
						}
					});
				}
				return response;
			}) as typeof fetch;
		});
		await dialog.getByLabel('Room reminder mode').selectOption('quiet');
		await dialog.getByRole('button', { name: 'Save room settings' }).click();
		await expect(dialog.getByRole('button', { name: 'Retry request' })).toBeVisible();
		await dialog.getByRole('button', { name: 'Retry request' }).click();
		await expect(dialog.getByRole('status')).toHaveText('Saved on this device.');
		expect(bodies.length).toBe(2);
		expect(bodies[0]).toEqual(bodies[1]);
		const opId = JSON.parse(bodies[0]).op_id;
		expect(
			server.query('SELECT COUNT(*) FROM reminder_processed_ops WHERE op_id = ?', [opId])
		).toEqual([[1]]);
	}
);

for (const retry of [false, true] as const) {
	test.skip(
		`expired device identity preserves draft and requires enrollment (${retry})`,
		{ annotation: PAUSED },
		async ({ server, openSession }) => {
			const page = await openSession('owner', PHONE);
			await signIn(page, server);
			const dialog = await openSettings(page);
			await dialog.getByRole('button', { name: 'Enroll this device' }).click();
			await expect(dialog.getByText('Status: Active')).toBeVisible();
			await dialog.getByLabel('Room summary time').fill('11:45');
			if (retry) {
				const attempts: string[] = [];

				async function loseResponse(route: Route) {
					if (route.request().method() === 'PATCH' && attempts.length === 0) {
						attempts.push(route.request().postData()!);
						const response = await route.fetch();
						expect(response.status()).toBe(200);
						await route.fulfill({ response: response, body: '{' });
					} else {
						await route.continue();
					}
				}

				await page.route('**/reminders/preferences', loseResponse);
				await dialog.getByRole('button', { name: 'Save room settings' }).click();
				await expect(dialog.getByRole('alert')).toContainText('result is unknown');
			}
			await page.context().clearCookies({ name: 'listapp-device' });
			await dialog
				.getByRole('button', { name: retry ? 'Retry request' : 'Save room settings' })
				.click();
			await expect(dialog.getByText('Status: Not enrolled')).toBeVisible();
			await expect(dialog.getByRole('alert')).toContainText('previous request may have committed');
			await expect(dialog.getByLabel('Room summary time')).toHaveValue('11:45');
			await expect(dialog.getByRole('button', { name: 'Retry request' })).toHaveCount(0);
			expect(server.query('SELECT COUNT(*) FROM reminder_installations')).toEqual([[1]]);
			await dialog.getByRole('button', { name: 'Enroll this device' }).click();
			await expect(dialog.getByText('Status: Active')).toBeVisible();
			await expect(dialog.getByLabel('Room summary time')).toHaveValue('11:45');
			expect(server.query('SELECT COUNT(*) FROM reminder_installations')).toEqual([[2]]);
		}
	);
}

test.skip(
	'revoked grant needs explicit resume',
	{ tag: '@core', annotation: PAUSED },
	async ({ server, openSession }) => {
		const page = await openSession('owner', PHONE);
		await signIn(page, server);
		let dialog = await openSettings(page);
		await dialog.getByRole('button', { name: 'Enroll this device' }).click();
		await expect(dialog.getByText('Status: Active')).toBeVisible();
		await dialog.getByRole('button', { name: 'Close' }).click();
		await page.getByRole('button', { name: 'Room menu' }).click();
		const savedPromise = page.waitForResponse(
			(r) => r.request().method() === 'DELETE' && r.url().endsWith('/session')
		);
		await page.getByRole('button', { name: 'Log out' }).click();
		await savedPromise;
		await expect(page.getByLabel('Room Password')).toBeVisible();
		await page.getByLabel('Room Password').fill(server.password);
		await page.getByLabel('Room Password').press('Enter');
		await expect(page.getByRole('button', { name: 'Add New List' })).toBeVisible();
		await page.getByRole('button', { name: 'Room menu' }).click();
		await page.getByRole('button', { name: 'Personal reminders' }).click();
		dialog = page.getByRole('dialog', { name: 'Personal reminders' });
		await expect(dialog.getByText('Status: Needs resume')).toBeVisible();
		await expect(dialog.getByRole('button', { name: 'Resume this room' })).toBeVisible();
		await dialog.getByRole('button', { name: 'Resume this room' }).click();
		await expect(dialog.getByText('Status: Active')).toBeVisible();
	}
);

test.skip(
	'opt out requires explicit resume',
	{ annotation: PAUSED },
	async ({ server, openSession }) => {
		const page = await openSession('owner', PHONE);
		await signIn(page, server);
		const dialog = await openSettings(page);
		await dialog.getByRole('button', { name: 'Enroll this device' }).click();
		await expect(dialog.getByText('Status: Active')).toBeVisible();
		await dialog.getByRole('button', { name: 'Opt out of this room' }).click();
		await expect(dialog.getByText('Status: Opted out')).toBeVisible();
		await dialog.getByRole('button', { name: 'Save device settings' }).click();
		await expect(dialog.getByText('Status: Opted out')).toBeVisible();
		await dialog.getByRole('button', { name: 'Resume this room' }).click();
		await expect(dialog.getByText('Status: Active')).toBeVisible();
	}
);

async function assertDeviceDraft(dialog: Locator) {
	await expect(dialog.getByLabel('Device time zone')).toHaveValue('Europe/Oslo');
	await expect(dialog.getByLabel('Confirm time zone change for all enrolled rooms')).toBeChecked();
	await expect(dialog.getByLabel('All-day reminder time')).toHaveValue('13:25');
	await expect(dialog.getByLabel('Pause reminders on this device')).toBeChecked();
}

async function editDeviceDraft(dialog: Locator) {
	// The initial setup in these tests uses UTC.
	await dialog.getByText('Change device time zone', { exact: true }).click();
	await dialog.getByLabel('Device time zone').fill('Europe/Oslo');
	await dialog.getByLabel('Confirm time zone change for all enrolled rooms').check();
	await dialog.getByLabel('All-day reminder time').fill('13:25');
	await dialog.getByLabel('Pause reminders on this device').check();
}

test.skip(
	'optout resume preserves unrelated drafts',
	{ annotation: PAUSED },
	async ({ server, openSession }) => {
		const page = await openSession('owner', PHONE);
		await signIn(page, server);
		const dialog = await openSettings(page);
		await dialog.getByText('Change time zone', { exact: true }).click();
		await dialog.getByLabel('Time zone for this device').fill('UTC');
		await dialog.getByRole('button', { name: 'Enroll this device' }).click();
		await expect(dialog.getByText('Status: Active')).toBeVisible();
		await dialog.getByLabel('Room reminder mode').selectOption('daily_summary');
		await dialog.getByLabel('Room summary time').fill('11:45');
		await dialog.getByRole('button', { name: 'Opt out of this room' }).click();
		await expect(dialog.getByText('Status: Opted out')).toBeVisible();
		await expect(dialog.getByLabel('Room reminder mode')).toHaveValue('daily_summary');
		await expect(dialog.getByLabel('Room summary time')).toHaveValue('11:45');
		await editDeviceDraft(dialog);
		await dialog.getByRole('button', { name: 'Resume this room' }).click();
		await expect(dialog.getByText('Status: Active')).toBeVisible();
		await assertDeviceDraft(dialog);
	}
);

test.skip(
	'enroll other room preserves existing device draft',
	{ annotation: PAUSED },
	async ({ server, openSession }) => {
		const admin = await openSession('admin', PHONE);
		const slug = await createRoomAsAdmin(admin, server, 'Cabin', CABIN_PASSWORD);
		const page = await openSession('owner', PHONE);
		await signIn(page, server);
		let dialog = await openSettings(page);
		await dialog.getByText('Change time zone', { exact: true }).click();
		await dialog.getByLabel('Time zone for this device').fill('UTC');
		await dialog.getByRole('button', { name: 'Enroll this device' }).click();
		await expect(dialog.getByText('Status: Active')).toBeVisible();
		await dialog.getByRole('button', { name: 'Close' }).click();
		await page.goto(appUrl(server, `room/${slug}`));
		await page.getByLabel('Room Password').fill(CABIN_PASSWORD);
		await page.getByLabel('Room Password').press('Enter');
		await expect(page.getByRole('button', { name: 'Add New List' })).toBeVisible();
		dialog = await openSettings(page);
		await editDeviceDraft(dialog);
		await dialog.getByRole('button', { name: 'Enroll this device' }).click();
		await expect(dialog.getByText('Status: Active')).toBeVisible();
		await assertDeviceDraft(dialog);
	}
);

for (const otherRoom of [false, true] as const) {
	for (const unknown of [false, true] as const) {
		test.skip(
			`enrollment expiry recovers only after explicit action (${unknown}, ${otherRoom})`,
			{ annotation: PAUSED },
			async ({ server, openSession }) => {
				let slug;
				if (otherRoom) {
					const admin = await openSession('admin', PHONE);
					slug = await createRoomAsAdmin(admin, server, 'Cabin', CABIN_PASSWORD);
				}
				const page = await openSession('owner', PHONE);
				await signIn(page, server);
				let dialog = await openSettings(page);
				await dialog.getByText('Change time zone', { exact: true }).click();
				await dialog.getByLabel('Time zone for this device').fill('UTC');
				await dialog.getByRole('button', { name: 'Enroll this device' }).click();
				await expect(dialog.getByText('Status: Active')).toBeVisible();
				if (otherRoom) {
					await dialog.getByRole('button', { name: 'Close' }).click();
					await page.goto(appUrl(server, `room/${slug}`));
					await page.getByLabel('Room Password').fill(CABIN_PASSWORD);
					await page.getByLabel('Room Password').press('Enter');
					await expect(page.getByRole('button', { name: 'Add New List' })).toBeVisible();
					dialog = await openSettings(page);
				} else {
					await dialog.getByRole('button', { name: 'Opt out of this room' }).click();
					await expect(dialog.getByText('Status: Opted out')).toBeVisible();
				}
				await dialog.getByLabel('Room reminder mode').selectOption('daily_summary');
				await dialog.getByLabel('Room summary time').fill('12:34');
				await editDeviceDraft(dialog);
				await page.evaluate((corrupt) => {
					const real = window.fetch;
					const attempts: unknown[] = [];
					Object.assign(window, { enrollmentAttempts: attempts });
					window.fetch = (async (...args: [url: string, init?: RequestInit]) => {
						const isEnrollment =
							args[0].endsWith('/reminders/enrollment') && args[1]?.method === 'POST';
						if (isEnrollment) attempts.push(JSON.parse(args[1]?.body as string));
						const response = await real(...args);
						if (isEnrollment && corrupt && attempts.length === 1) {
							if (response.status !== 200) throw new Error('First enrollment failed');
							return new Response('{', {
								status: 200,
								headers: { 'Content-Type': 'application/json' }
							});
						}
						return response;
					}) as typeof fetch;
				}, unknown);
				if (unknown) {
					await dialog
						.getByRole('button', { name: otherRoom ? 'Enroll this device' : 'Resume this room' })
						.click();
					await expect(dialog.getByRole('alert')).toContainText('result is unknown');
				}
				{
					using db = storage(server);
					db.execute("UPDATE reminder_installations SET expires_at = '2000-01-01T00:00:00Z'");
				}
				await dialog
					.getByRole('button', {
						name: unknown ? 'Retry request' : otherRoom ? 'Enroll this device' : 'Resume this room'
					})
					.click();
				await expect(dialog.getByText('Status: Not enrolled')).toBeVisible();
				await expect(dialog.getByRole('alert')).toContainText('unavailable or expired');
				let attempts = await page.evaluate<Record<string, string>[]>('window.enrollmentAttempts');
				if (unknown) {
					await expect(dialog.getByRole('alert')).toContainText(
						'previous request may have committed'
					);
					expect(attempts.length).toBe(2);
					expect(attempts[0]).toEqual(attempts[1]);
				} else {
					expect(attempts.length).toBe(1);
				}
				expect(attempts.every((body) => !('timezone' in body))).toBe(true);
				await expect(dialog.getByLabel('Room summary time')).toHaveValue('12:34');
				await expect(dialog.getByLabel('Room reminder mode')).toHaveValue('daily_summary');
				await dialog.getByText('Change time zone', { exact: true }).click();
				await expect(dialog.getByLabel('Time zone for this device')).toHaveValue('Europe/Oslo');
				expect(server.query('SELECT COUNT(*) FROM reminder_installations')).toEqual([[1]]);
				const oldId = attempts.at(-1)!.op_id;
				await dialog.getByRole('button', { name: 'Enroll this device' }).click();
				await expect(dialog.getByText('Status: Active')).toBeVisible();
				attempts = await page.evaluate('window.enrollmentAttempts');
				expect(attempts.at(-1)!.op_id).not.toEqual(oldId);
				expect(attempts.at(-1)!.timezone).toBe('Europe/Oslo');
				await expect(dialog.getByLabel('All-day reminder time')).toHaveValue('13:25');
				await expect(dialog.getByLabel('Pause reminders on this device')).toBeChecked();
				expect(server.query('SELECT COUNT(*) FROM reminder_installations')).toEqual([[2]]);
			}
		);
	}
}

test.skip(
	'enrollment 422 retains real validation error',
	{ annotation: PAUSED },
	async ({ server, openSession }) => {
		const page = await openSession('owner', PHONE);
		await signIn(page, server);
		const dialog = await openSettings(page);
		await dialog.getByRole('button', { name: 'Enroll this device' }).click();
		await expect(dialog.getByText('Status: Active')).toBeVisible();
		await dialog.getByRole('button', { name: 'Opt out of this room' }).click();
		await expect(dialog.getByText('Status: Opted out')).toBeVisible();
		await dialog.getByLabel('Room summary time').fill('');
		await dialog.getByRole('button', { name: 'Resume this room' }).click();
		await expect(dialog.getByRole('alert')).toContainText('Enter summary time as HH:MM');
		await expect(dialog.getByRole('alert')).not.toContainText('unavailable or expired');
		await expect(dialog.getByText('Status: Opted out')).toBeVisible();
		await expect(dialog.getByLabel('Room summary time')).toHaveValue('');
		expect(server.query('SELECT COUNT(*) FROM reminder_installations')).toEqual([[1]]);
	}
);

test.skip(
	'enrollment expiry identity load failure keeps unknown warning',
	{ annotation: PAUSED },
	async ({ server, openSession }) => {
		const page = await openSession('owner', PHONE);
		await signIn(page, server);
		const dialog = await openSettings(page);
		await dialog.getByRole('button', { name: 'Enroll this device' }).click();
		await expect(dialog.getByText('Status: Active')).toBeVisible();
		await dialog.getByRole('button', { name: 'Opt out of this room' }).click();
		await expect(dialog.getByText('Status: Opted out')).toBeVisible();
		await dialog.getByLabel('Room summary time').fill('12:34');
		await page.evaluate(() => {
			const real = window.fetch;
			let corrupt = true;
			const state = Object.assign(window, { failIdentityReads: false });
			window.fetch = (async (...args: [url: string, init?: RequestInit]) => {
				if (
					state.failIdentityReads &&
					args[1]?.method === 'GET' &&
					args[0].includes('/reminders/preferences')
				)
					throw new TypeError('offline');
				const response = await real(...args);
				if (corrupt && args[0].endsWith('/reminders/enrollment') && args[1]?.method === 'POST') {
					corrupt = false;
					if (response.status !== 200) throw new Error('First enrollment failed');
					return new Response('{', { status: 200 });
				}
				return response;
			}) as typeof fetch;
		});
		await dialog.getByRole('button', { name: 'Resume this room' }).click();
		await expect(dialog.getByRole('alert')).toContainText('result is unknown');
		{
			using db = storage(server);
			db.execute("UPDATE reminder_installations SET expires_at = '2000-01-01T00:00:00Z'");
		}
		await page.evaluate('window.failIdentityReads = true');
		await dialog.getByRole('button', { name: 'Retry request' }).click();
		await expect(dialog.getByRole('alert')).toContainText('previous request may have committed');
		await expect(dialog.getByRole('button', { name: 'Try loading again' })).toBeVisible();
		await expect(dialog.getByText('Status: Opted out')).toHaveCount(0);
		await page.evaluate('window.failIdentityReads = false');
		await dialog.getByRole('button', { name: 'Try loading again' }).click();
		await expect(dialog.getByText('Status: Not enrolled')).toBeVisible();
		await expect(dialog.getByRole('alert')).toContainText('previous request may have committed');
		await expect(dialog.getByLabel('Room summary time')).toHaveValue('12:34');
		expect(server.query('SELECT COUNT(*) FROM reminder_installations')).toEqual([[1]]);
	}
);

test.skip(
	'conflict requires reload and preserves draft',
	{ annotation: PAUSED },
	async ({ server, openSession }) => {
		const page = await openSession('owner', PHONE);
		await signIn(page, server);
		const dialog = await openSettings(page);
		await dialog.getByRole('button', { name: 'Enroll this device' }).click();
		await expect(dialog.getByText('Status: Active')).toBeVisible();
		const result = await page.evaluate(async (slug) => {
			const url = `/api/v1/rooms/${slug}/reminders/preferences`;
			const current = await (await fetch(url)).json();
			const response = await fetch(url, {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					op_id: crypto.randomUUID(),
					base_revision: current.enrollment.revision,
					mode: 'quiet'
				})
			});
			return response.status;
		}, server.roomSlug);
		expect(result).toBe(200);
		await dialog.getByLabel('Room summary time').fill('11:45');
		await dialog.getByRole('button', { name: 'Save room settings' }).click();
		await expect(dialog.getByRole('alert')).toContainText('Settings changed elsewhere');
		await expect(dialog.getByRole('button', { name: 'Save room settings' })).toBeDisabled();
		await dialog.getByRole('button', { name: 'Load latest revisions' }).click();
		await expect(dialog.getByLabel('Room summary time')).toHaveValue('11:45');
		await expect(dialog.getByRole('button', { name: 'Save room settings' })).toBeEnabled();
	}
);

test.skip(
	'device settings are private to each installation',
	{ annotation: PAUSED },
	async ({ server, openSession }) => {
		const first = await openSession('first', PHONE);
		const second = await openSession('second', PHONE);
		await signIn(first, server);
		await signIn(second, server);
		const firstDialog = await openSettings(first);
		await firstDialog.getByRole('button', { name: 'Enroll this device' }).click();
		await expect(firstDialog.getByText('Status: Active')).toBeVisible();
		await firstDialog.getByLabel('All-day reminder time').fill('13:25');
		await firstDialog.getByRole('button', { name: 'Save device settings' }).click();
		await expect(firstDialog.getByRole('status')).toHaveText('Saved on this device.');
		const secondDialog = await openSettings(second);
		await secondDialog.getByRole('button', { name: 'Enroll this device' }).click();
		await expect(secondDialog.getByText('Status: Active')).toBeVisible();
		await expect(secondDialog.getByLabel('All-day reminder time')).toHaveValue('09:00');
		await expect(firstDialog.getByLabel('All-day reminder time')).toHaveValue('13:25');
	}
);

test(
	'share visitor has no personal controls',
	{ tag: '@all-engines' },
	async ({ server, openSession }) => {
		const member = await withoutShareSheet(await openSession('member', PHONE));
		const visitor = await openSession('visitor', PHONE);
		await signIn(member, server);
		await createList(member, 'Groceries');
		await visitor.goto(await shareLink(member));
		await expect(visitor.getByRole('heading', { name: 'Groceries' })).toBeVisible();
		await expect(visitor.getByRole('button', { name: 'Room menu' })).toHaveCount(0);
		await expect(visitor.getByText('Personal reminders')).toHaveCount(0);
	}
);

test.skip(
	'device controls persist and retry exact unknown write',
	{ annotation: PAUSED },
	async ({ server, openSession }) => {
		const page = await openSession('owner', PHONE);
		await signIn(page, server);
		let dialog = await openSettings(page);
		await dialog.getByRole('button', { name: 'Enroll this device' }).click();
		await expect(dialog.getByText('Status: Active')).toBeVisible();
		await expect(
			dialog.getByText('These apply to every room enrolled on this device.')
		).toBeVisible();
		await expect(dialog.getByLabel('Enable quiet hours')).toBeChecked();
		await expect(dialog.getByLabel('Quiet hours start')).toHaveValue('22:00');
		await expect(dialog.getByLabel('Quiet hours end')).toHaveValue('08:00');
		await expect(dialog.getByLabel('Daily cap (1–50)')).toHaveValue('10');
		await expect(dialog.getByLabel('Minimum spacing in minutes (1–60)')).toHaveValue('10');
		await expect(dialog.getByLabel('Notification content privacy')).toHaveValue('generic');
		await expect(dialog.getByLabel('Enable overdue repeat')).not.toBeChecked();
		await dialog.getByLabel('Quiet hours start').fill('21:15');
		await dialog.getByLabel('Quiet hours end').fill('07:30');
		await dialog.getByLabel('Daily cap (1–50)').fill('23');
		await dialog.getByLabel('Minimum spacing in minutes (1–60)').fill('17');
		await dialog.getByLabel('Notification content privacy').selectOption('names');
		await dialog.getByLabel('Enable overdue repeat').check();
		await dialog.getByLabel('Overdue repeat interval in days (1–30)').fill('9');
		const bodies: string[] = [];

		async function corruptFirst(route: Route) {
			if (route.request().method() !== 'PATCH') {
				await route.continue();
				return;
			}
			bodies.push(route.request().postData()!);
			if (bodies.length === 1) {
				const response = await route.fetch();
				expect(response.status()).toBe(200);
				await route.fulfill({ response: response, body: '{}' });
			} else {
				await route.continue();
			}
		}

		await page.route('**/reminders/preferences/device', corruptFirst);
		await dialog.getByRole('button', { name: 'Save device settings' }).click();
		await expect(dialog.getByRole('button', { name: 'Retry request' })).toBeVisible();
		await expect(dialog.getByLabel('Quiet hours start')).toBeDisabled();
		await expect(dialog.getByLabel('Notification content privacy')).toBeDisabled();
		await dialog.getByRole('button', { name: 'Retry request' }).click();
		await expect(dialog.getByRole('status')).toHaveText('Saved on this device.');
		expect(bodies.length).toBe(2);
		expect(bodies[0]).toEqual(bodies[1]);
		const body = JSON.parse(bodies[0]);
		expect([
			body.quiet_hours,
			body.daily_cap,
			body.spacing_minutes,
			body.content_privacy,
			body.overdue_repeat_days
		]).toEqual([{ start: '21:15', end: '07:30' }, 23, 17, 'names', 9]);
		await page.unroute('**/reminders/preferences/device', corruptFirst);
		await dialog.getByRole('button', { name: 'Close' }).click();
		await page.getByRole('button', { name: 'Room menu' }).click();
		await page.getByRole('button', { name: 'Personal reminders', exact: true }).click();
		dialog = page.getByRole('dialog', { name: 'Personal reminders' });
		await expect(dialog.getByLabel('Quiet hours start')).toHaveValue('21:15');
		await expect(dialog.getByLabel('Quiet hours end')).toHaveValue('07:30');
		await expect(dialog.getByLabel('Daily cap (1–50)')).toHaveValue('23');
		await expect(dialog.getByLabel('Minimum spacing in minutes (1–60)')).toHaveValue('17');
		await expect(dialog.getByLabel('Notification content privacy')).toHaveValue('names');
		await expect(dialog.getByLabel('Enable overdue repeat')).toBeChecked();
		await expect(dialog.getByLabel('Overdue repeat interval in days (1–30)')).toHaveValue('9');
		await dialog.getByLabel('Enable quiet hours').uncheck();
		await dialog.getByLabel('Enable overdue repeat').uncheck();
		await dialog.getByRole('button', { name: 'Save device settings' }).click();
		await expect(dialog.getByRole('status')).toHaveText('Saved on this device.');
		await dialog.getByRole('button', { name: 'Close' }).click();
		await page.getByRole('button', { name: 'Room menu' }).click();
		await page.getByRole('button', { name: 'Personal reminders', exact: true }).click();
		dialog = page.getByRole('dialog', { name: 'Personal reminders' });
		await expect(dialog.getByLabel('Enable quiet hours')).not.toBeChecked();
		await expect(dialog.getByLabel('Enable overdue repeat')).not.toBeChecked();
		await expect(dialog.getByLabel('Quiet hours start')).toHaveCount(0);
		await expect(dialog.getByLabel('Overdue repeat interval in days (1–30)')).toHaveCount(0);
	}
);

test.skip(
	'device controls reject invalid bounds and preserve offline draft',
	{ annotation: PAUSED },
	async ({ server, openSession }) => {
		const page = await openSession('owner', PHONE);
		await signIn(page, server);
		const dialog = await openSettings(page);
		await dialog.getByRole('button', { name: 'Enroll this device' }).click();
		await expect(dialog.getByText('Status: Active')).toBeVisible();
		const writes: string[] = [];
		page.on('request', (request) => {
			if (request.method() === 'PATCH' && request.url().endsWith('/reminders/preferences/device'))
				writes.push(request.postData()!);
		});
		await dialog.getByLabel('Enable overdue repeat').check();
		for (const [label, values, valid] of [
			['Daily cap (1–50)', ['0', '51', '1.5', ''], '10'],
			['Minimum spacing in minutes (1–60)', ['0', '61', '1.5', ''], '10'],
			['Overdue repeat interval in days (1–30)', ['0', '31', '1.5', ''], '1']
		] as const) {
			for (const value of values) {
				await dialog.getByLabel(label).fill(value);
				await dialog.getByRole('button', { name: 'Save device settings' }).click();
				await expect(dialog.getByRole('alert')).toContainText('whole numbers');
				expect(writes).toEqual([]);
			}
			await dialog.getByLabel(label).fill(valid);
		}
		await dialog.getByLabel('Quiet hours end').fill('22:00');
		await dialog.getByRole('button', { name: 'Save device settings' }).click();
		await expect(dialog.getByRole('alert')).toContainText('different start and end');
		expect(writes).toEqual([]);
		await dialog.getByLabel('Quiet hours end').fill('08:00');
		await dialog.getByLabel('Daily cap (1–50)').fill('42');
		await page.context().setOffline(true);
		await expect(dialog.getByRole('button', { name: 'Save device settings' })).toBeDisabled();
		await expect(dialog.getByLabel('Daily cap (1–50)')).toHaveValue('42');
		await page.context().setOffline(false);
		await expect(dialog.getByRole('button', { name: 'Save device settings' })).toBeEnabled();
		await expect(dialog.getByLabel('Daily cap (1–50)')).toHaveValue('42');
		expect(writes).toEqual([]);
	}
);

test.skip(
	'time settings oslo and 24 hour controls',
	{ annotation: PAUSED },
	async ({ server, openSession }) => {
		const page = await openSession('owner', { ...PHONE, locale: 'en-US' });
		await signIn(page, server);
		const dialog = await openSettings(page);
		await expect(dialog.getByText('Time zone: Europe/Oslo', { exact: true })).toBeVisible();
		await expect(dialog.getByLabel('Room summary time')).toHaveAttribute('type', 'text');
		await expect(dialog.getByLabel('Room summary time')).toHaveAttribute('inputmode', 'text');
		await dialog.getByLabel('Room summary time').fill('13:45');
		await dialog.getByRole('button', { name: 'Enroll this device' }).click();
		await expect(dialog.getByText('Status: Active')).toBeVisible();
		await expect(dialog.getByText('Device time zone: Europe/Oslo')).toBeVisible();
		await dialog.getByLabel('Room reminder mode').selectOption('quiet');
		await expect(dialog.getByLabel('Room summary time')).toHaveCount(0);
		await dialog.getByLabel('Room reminder mode').selectOption('custom');
		await expect(dialog.getByRole('button', { name: 'Edit custom room rules' })).toBeVisible();
		await dialog.getByRole('button', { name: 'Save room settings' }).click();
		await expect(dialog.getByRole('status')).toHaveText('Saved on this device.');
		await dialog.getByRole('button', { name: 'Edit custom room rules' }).click();
		const editor = page.getByRole('dialog', { name: 'Personal room reminders' });
		await expect(editor.getByRole('button', { name: 'Add relative rule' })).toBeVisible();
	}
);

test.skip(
	'custom summary and invalid 24 hour time',
	{ annotation: PAUSED },
	async ({ server, openSession }) => {
		const page = await openSession('owner', { ...PHONE, locale: 'en-US' });
		await signIn(page, server);
		const dialog = await openSettings(page);
		const summary = dialog.getByLabel('Room summary time');
		await summary.fill('24:00');
		await dialog.getByRole('button', { name: 'Enroll this device' }).click();
		await expect(dialog.getByRole('alert')).toContainText('HH:MM');
		await expect(dialog.getByText('Status: Not enrolled')).toBeVisible();
		await summary.fill('13:45');
		await dialog.getByRole('button', { name: 'Enroll this device' }).click();
		await expect(dialog.getByText('Status: Active')).toBeVisible();
		for (const mode of ['quiet', 'scheduled', 'custom']) {
			await dialog.getByLabel('Room reminder mode').selectOption(mode);
			await expect(dialog.getByLabel('Room summary time')).toHaveCount(0);
		}
		await dialog.getByRole('button', { name: 'Save room settings' }).click();
		await expect(dialog.getByRole('status')).toHaveText('Saved on this device.');
		await dialog.getByRole('button', { name: 'Edit custom room rules' }).click();
		const editor = page.getByRole('dialog', { name: 'Personal room reminders' });
		await editor.getByLabel('Include daily summary').check();
		await editor.getByRole('button', { name: 'Save policy' }).click();
		await expect(editor.getByText('Saved on this device.')).toBeVisible();
		await editor.getByRole('button', { name: 'Close' }).click();
		await expect(dialog.getByLabel('Room summary time')).toHaveValue('13:45');
		await dialog.getByLabel('Room reminder mode').selectOption('scheduled');
		await expect(dialog.getByLabel('Room summary time')).toHaveCount(0);
		await dialog.getByLabel('Room reminder mode').selectOption('custom');
		await expect(dialog.getByLabel('Room summary time')).toHaveValue('13:45');
	}
);

test.skip(
	'custom policy refresh preserves device draft and room saves',
	{ annotation: PAUSED },
	async ({ server, openSession }) => {
		const page = await openSession('owner', { ...PHONE, locale: 'en-US' });
		await signIn(page, server);
		const dialog = await openSettings(page);
		await dialog.getByLabel('Room reminder mode').selectOption('custom');
		await dialog.getByRole('button', { name: 'Enroll this device' }).click();
		await expect(dialog.getByText('Status: Active')).toBeVisible();
		await dialog.getByLabel('All-day reminder time').fill('14:25');
		const opener = dialog.getByRole('button', { name: 'Edit custom room rules' });
		await opener.click();
		const editor = page.getByRole('dialog', { name: 'Personal room reminders' });
		await editor.getByLabel('Include daily summary').check();
		await editor.getByRole('button', { name: 'Add relative rule' }).click();
		await editor.getByRole('button', { name: 'Save policy' }).click();
		await expect(editor.getByText('Saved on this device.')).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(editor).toHaveCount(0);
		await expect(opener).toBeFocused();
		await expect(dialog.getByLabel('All-day reminder time')).toHaveValue('14:25');
		await dialog.getByLabel('Room summary time').fill('15:30');
		await dialog.getByRole('button', { name: 'Save room settings' }).click();
		await expect(dialog.getByRole('status')).toHaveText('Saved on this device.');
		await opener.click();
		await editor.getByLabel('Schedule').selectOption('scheduled');
		await editor.getByRole('button', { name: 'Save policy' }).click();
		await expect(editor.getByText('Saved on this device.')).toBeVisible();
		await editor.getByRole('button', { name: 'Close' }).click();
		await expect(dialog.getByLabel('Room reminder mode')).toHaveValue('scheduled');
		await expect(dialog.getByLabel('Room summary time')).toHaveCount(0);
		await expect(dialog.getByLabel('All-day reminder time')).toHaveValue('14:25');
		await dialog.getByRole('button', { name: 'Save room settings' }).click();
		await expect(dialog.getByRole('status')).toHaveText('Saved on this device.');
	}
);

test.skip(
	'hidden invalid summary does not block enroll or room save',
	{ annotation: PAUSED },
	async ({ server, openSession }) => {
		const page = await openSession('owner', PHONE);
		await signIn(page, server);
		const dialog = await openSettings(page);
		await dialog.getByLabel('Room summary time').fill('');
		await dialog.getByLabel('Room reminder mode').selectOption('quiet');
		await dialog.getByRole('button', { name: 'Enroll this device' }).click();
		await expect(dialog.getByText('Status: Active')).toBeVisible();
		await dialog.getByLabel('Room reminder mode').selectOption('daily_summary');
		await expect(dialog.getByLabel('Room summary time')).toHaveValue('');
		await dialog.getByLabel('Room reminder mode').selectOption('scheduled');
		await dialog.getByRole('button', { name: 'Save room settings' }).click();
		await expect(dialog.getByRole('status')).toHaveText('Saved on this device.');
		await dialog.getByLabel('Room reminder mode').selectOption('daily_summary');
		await dialog.getByLabel('Room summary time').fill('11:30');
		await dialog.getByRole('button', { name: 'Save room settings' }).click();
		await expect(dialog.getByRole('status')).toHaveText('Saved on this device.');
	}
);

test.skip(
	'custom summary read failure is visible and retryable',
	{ annotation: PAUSED },
	async ({ server, openSession }) => {
		const page = await openSession('owner', PHONE);
		await signIn(page, server);
		let dialog = await openSettings(page);
		await dialog.getByLabel('Room reminder mode').selectOption('custom');
		await dialog.getByRole('button', { name: 'Enroll this device' }).click();
		await expect(dialog.getByText('Status: Active')).toBeVisible();
		await dialog.getByRole('button', { name: 'Close' }).click();
		await page.route('**/reminders/policy', (route) => route.abort());
		await page.getByRole('button', { name: 'Room menu' }).click();
		await page.getByRole('button', { name: 'Personal reminders' }).click();
		dialog = page.getByRole('dialog', { name: 'Personal reminders' });
		await expect(dialog.getByRole('alert')).toContainText('Could not check');
		await expect(dialog.getByLabel('Room summary time')).toBeVisible();
		await page.unroute('**/reminders/policy');
		await dialog.getByRole('button', { name: 'Retry custom summary check' }).click();
		await expect(dialog.getByRole('alert')).toHaveCount(0);
		await expect(dialog.getByLabel('Room summary time')).toHaveCount(0);
	}
);

test.skip(
	'policy close refresh failure requires retry',
	{ annotation: PAUSED },
	async ({ server, openSession }) => {
		const page = await openSession('owner', PHONE);
		await signIn(page, server);
		const dialog = await openSettings(page);
		await dialog.getByLabel('Room reminder mode').selectOption('custom');
		await dialog.getByRole('button', { name: 'Enroll this device' }).click();
		await expect(dialog.getByText('Status: Active')).toBeVisible();
		await dialog.getByRole('button', { name: 'Edit custom room rules' }).click();
		const editor = page.getByRole('dialog', { name: 'Personal room reminders' });
		await editor.getByLabel('Include daily summary').check();
		await editor.getByRole('button', { name: 'Save policy' }).click();
		await expect(editor.getByText('Saved on this device.')).toBeVisible();
		await page.route('**/reminders/preferences', (route) => route.abort());
		await editor.getByRole('button', { name: 'Close' }).click();
		await expect(dialog.getByRole('alert')).toContainText('Could not refresh');
		await expect(dialog.getByRole('button', { name: 'Save room settings' })).toBeDisabled();
		await page.unroute('**/reminders/preferences');
		await dialog.getByRole('button', { name: 'Retry room settings refresh' }).click();
		await expect(dialog.getByLabel('Room summary time')).toBeVisible();
		await dialog.getByRole('button', { name: 'Save room settings' }).click();
		await expect(dialog.getByRole('status')).toHaveText('Saved on this device.');
	}
);

for (const dirty of [false, true] as const) {
	test.skip(
		`policy refresh concurrent room summary (${dirty})`,
		{ annotation: PAUSED },
		async ({ server, openSession }) => {
			const page = await openSession('owner', PHONE);
			await signIn(page, server);
			const dialog = await openSettings(page);
			await dialog.getByLabel('Room reminder mode').selectOption('custom');
			await dialog.getByRole('button', { name: 'Enroll this device' }).click();
			await expect(dialog.getByText('Status: Active')).toBeVisible();
			await dialog.getByLabel('All-day reminder time').fill('14:25');
			await dialog.getByRole('button', { name: 'Edit custom room rules' }).click();
			const editor = page.getByRole('dialog', { name: 'Personal room reminders' });
			await editor.getByLabel('Include daily summary').check();
			await editor.getByRole('button', { name: 'Save policy' }).click();
			await expect(editor.getByText('Saved on this device.')).toBeVisible();
			await editor.getByRole('button', { name: 'Close' }).click();
			const summary = dialog.getByLabel('Room summary time');
			await expect(summary).toHaveValue('09:00');
			if (dirty) {
				await summary.fill('11:15');
			}
			await dialog.getByRole('button', { name: 'Edit custom room rules' }).click();
			await expect(editor.getByLabel('Schedule')).toHaveValue('custom');
			const result = await page.evaluate(async (slug) => {
				const url = `/api/v1/rooms/${slug}/reminders/preferences`;
				const current = await (await fetch(url)).json();
				const response = await fetch(url, {
					method: 'PATCH',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({
						op_id: crypto.randomUUID(),
						base_revision: current.enrollment.revision,
						summary_time: '16:30'
					})
				});
				return response.status;
			}, server.roomSlug);
			expect(result).toBe(200);
			await editor.getByRole('button', { name: 'Close' }).click();
			if (dirty) {
				await expect(dialog.getByRole('alert')).toContainText('changed elsewhere');
				await expect(summary).toHaveValue('11:15');
				await expect(dialog.getByRole('button', { name: 'Save room settings' })).toBeDisabled();
			} else {
				await expect(summary).toHaveValue('16:30');
				await dialog.getByRole('button', { name: 'Save room settings' }).click();
				await expect(dialog.getByRole('status')).toHaveText('Saved on this device.');
			}
			expect(
				await page.evaluate(
					async (slug) =>
						(await (await fetch(`/api/v1/rooms/${slug}/reminders/preferences`)).json()).enrollment
							.summary_time,
					server.roomSlug
				)
			).toBe('16:30');
			await expect(dialog.getByLabel('All-day reminder time')).toHaveValue('14:25');
		}
	);
}

test.skip(
	'custom summary refreshes after mode saves',
	{ annotation: PAUSED },
	async ({ server, openSession }) => {
		const page = await openSession('owner', PHONE);
		await signIn(page, server);
		const dialog = await openSettings(page);
		await dialog.getByLabel('Room reminder mode').selectOption('custom');
		await dialog.getByRole('button', { name: 'Enroll this device' }).click();
		await expect(dialog.getByText('Status: Active')).toBeVisible();
		await dialog.getByRole('button', { name: 'Edit custom room rules' }).click();
		const editor = page.getByRole('dialog', { name: 'Personal room reminders' });
		await editor.getByLabel('Include daily summary').check();
		await editor.getByRole('button', { name: 'Save policy' }).click();
		await expect(editor.getByText('Saved on this device.')).toBeVisible();
		await editor.getByRole('button', { name: 'Close' }).click();
		await expect(dialog.getByLabel('Room summary time')).toBeVisible();
		await dialog.getByLabel('Room reminder mode').selectOption('scheduled');
		await dialog.getByRole('button', { name: 'Save room settings' }).click();
		await expect(dialog.getByRole('status')).toHaveText('Saved on this device.');
		await dialog.getByLabel('Room reminder mode').selectOption('custom');
		await dialog.getByRole('button', { name: 'Save room settings' }).click();
		await expect(dialog.getByRole('status')).toHaveText('Saved on this device.');
		const policy = await page.evaluate(
			async (slug) => (await (await fetch(`/api/v1/rooms/${slug}/reminders/policy`)).json()).policy,
			server.roomSlug
		);
		expect(policy.preset).toBe('custom');
		expect(policy.summary_enabled).toBe(false);
		await expect(dialog.getByLabel('Room summary time')).toHaveCount(0);
	}
);

test.skip(
	'policy refresh failure after mode save is retryable',
	{ annotation: PAUSED },
	async ({ server, openSession }) => {
		const page = await openSession('owner', PHONE);
		await signIn(page, server);
		const dialog = await openSettings(page);
		await dialog.getByRole('button', { name: 'Enroll this device' }).click();
		await expect(dialog.getByText('Status: Active')).toBeVisible();
		await page.route('**/reminders/policy', (route) => route.abort());
		await dialog.getByLabel('Room reminder mode').selectOption('scheduled');
		await dialog.getByRole('button', { name: 'Save room settings' }).click();
		await expect(dialog.getByRole('status')).toHaveText('Saved on this device.');
		await dialog.getByLabel('Room reminder mode').selectOption('custom');
		await expect(dialog.getByRole('alert')).toContainText('Could not check');
		await expect(dialog.getByLabel('Room summary time')).toBeVisible();
		await page.unroute('**/reminders/policy');
		await dialog.getByRole('button', { name: 'Retry custom summary check' }).click();
		await expect(dialog.getByRole('alert')).toHaveCount(0);
		await expect(dialog.getByLabel('Room summary time')).toHaveCount(0);
	}
);

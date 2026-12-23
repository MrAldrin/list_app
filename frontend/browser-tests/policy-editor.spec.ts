/** The private policy editor uses room-owned public identifiers and direct writes. */
import type { Route, Response } from '@playwright/test';
import { PHONE, addItem, createList, shareLink, signIn } from './support/app';
import { expect, test } from './support/fixtures';
import { PAUSED, days, openSettings, setDate } from './support/steps';

test.skip(
	'policy inheritance preview and retry',
	{ annotation: PAUSED },
	async ({ server, openSession }) => {
		const page = await openSession('owner', PHONE);
		await signIn(page, server);
		const settings = await openSettings(page);
		await settings.getByRole('button', { name: 'Enroll this device' }).click();
		await expect(settings.getByText('Status: Active')).toBeVisible();
		await settings.getByRole('button', { name: 'Close' }).click();
		await createList(page, 'Groceries');
		await addItem(page, 'milk');
		await setDate(page, 'milk', days(10));
		await page.getByRole('button', { name: /^Due items:/ }).click();
		const panel = page.getByRole('dialog', { name: 'Due items' });
		await panel.getByRole('button', { name: 'List reminder policy' }).click();
		let editor = page.getByRole('dialog', { name: 'Personal list reminders' });
		await expect(editor.getByText('Effective source: room')).toBeVisible();
		await editor.getByLabel('Policy').selectOption('off');
		await editor.getByRole('button', { name: 'Save policy' }).click();
		await expect(editor.getByText('Saved on this device.')).toBeVisible();
		await editor.getByLabel('Policy').selectOption('inherit');
		await editor.getByRole('button', { name: 'Save policy' }).click();
		await expect(editor.getByText('Effective source: room')).toBeVisible();
		await editor.getByRole('button', { name: 'Close' }).click();
		await panel.getByRole('button', { name: 'Private reminder settings for milk' }).click();
		editor = page.getByRole('dialog', { name: 'Personal item reminders' });
		await editor.getByLabel('Policy').selectOption('replace');
		await editor.getByLabel('Schedule').selectOption('custom');
		await editor.getByRole('button', { name: 'Add relative rule' }).click();
		await editor.getByRole('button', { name: 'Preview next five' }).click();
		await expect(editor.getByRole('heading', { name: 'Preview: item policy' })).toBeVisible();
		const bodies: (string | null)[] = [];

		async function loseFirst(route: Route) {
			if (route.request().method() !== 'PUT') {
				await route.continue();
				return;
			}
			bodies.push(route.request().postData());
			if (bodies.length === 1) {
				expect((await route.fetch()).status()).toBe(200);
				await route.abort();
			} else {
				await route.continue();
			}
		}

		await page.route('**/reminders/items/*/policy', loseFirst);
		await editor.getByRole('button', { name: 'Save policy' }).click();
		await expect(editor.getByRole('button', { name: 'Retry request' })).toBeVisible();
		await editor.getByRole('button', { name: 'Retry request' }).click();
		await expect(editor.getByText('Saved on this device.')).toBeVisible();
		expect(bodies.length).toBe(2);
		expect(bodies[0]).toEqual(bodies[1]);
		await page.context().setOffline(true);
		await expect(editor.getByRole('button', { name: 'Save policy' })).toBeDisabled();
		await expect(editor.getByLabel('Amount before due')).toHaveValue('1');
		await page.context().setOffline(false);
	}
);

test.skip(
	'fixed identity and explicit conflict recovery',
	{ annotation: PAUSED },
	async ({ server, openSession }) => {
		const page = await openSession('owner', PHONE);
		await signIn(page, server);
		const settings = await openSettings(page);
		await settings.getByRole('button', { name: 'Enroll this device' }).click();
		await expect(settings.getByText('Status: Active')).toBeVisible();
		await settings.getByRole('button', { name: 'Close' }).click();
		await createList(page, 'Groceries');
		await addItem(page, 'milk');
		await setDate(page, 'milk', days(10));
		await page.getByRole('button', { name: /^Due items:/ }).click();
		await page
			.getByRole('dialog', { name: 'Due items' })
			.getByRole('button', { name: 'Private reminder settings for milk' })
			.click();
		const editor = page.getByRole('dialog', { name: 'Personal item reminders' });
		await editor.getByLabel('Policy').selectOption('replace');
		await editor.getByLabel('Schedule').selectOption('custom');
		await editor.getByRole('button', { name: 'Add fixed wall time' }).click();
		await editor.getByLabel('Wall date').fill(days(800));
		await expect(editor.getByLabel('Wall time')).toHaveAttribute('inputmode', 'text');
		await editor.getByLabel('Wall time').fill('12:00');
		await editor.getByLabel('Time zone').fill('UTC');

		async function savePolicy(): Promise<Response> {
			const saved = page.waitForResponse(
				(r) => r.url().includes('/reminders/items/') && r.request().method() === 'PUT'
			);
			await editor.getByRole('button', { name: 'Save policy' }).click();
			return saved;
		}

		const response = await savePolicy();
		const first = (await response.json()).policy;
		const original = first.rules[0];
		await expect(editor.getByText('Confirmed UTC:')).toBeVisible();
		const unchanged = await savePolicy();
		expect((await unchanged.json()).policy.rules[0].id).toEqual(original.id);
		await editor.getByLabel('Wall time').fill('13:00');
		const edited = await savePolicy();
		const changed = (await edited.json()).policy;
		expect(changed.rules[0].id).not.toEqual(original.id);
		const url = edited.url();
		const external = await page.request.put(url, {
			headers: { Origin: await page.evaluate('location.origin') },
			data: {
				op_id: 'd8c615e2-0b61-4739-b125-8312dcc0113e',
				base_revision: changed.revision,
				state: 'off'
			}
		});
		expect(external.status()).toBe(200);
		await editor.getByLabel('Wall time').fill('14:00');
		await editor.getByRole('button', { name: 'Save policy' }).click();
		await expect(editor.getByRole('button', { name: 'Load latest revision' })).toBeVisible();
		await editor.getByRole('button', { name: 'Load latest revision' }).click();
		await expect(editor.getByLabel('Wall time')).toHaveValue('14:00');
	}
);

test.skip(
	'device zone updates due views without reload',
	{ annotation: PAUSED },
	async ({ server, openSession }) => {
		const page = await openSession('owner', { ...PHONE, timezoneId: 'UTC' });
		await page.clock.install({ time: '2035-01-01T23:30:00Z' });
		await signIn(page, server);
		let settings = await openSettings(page);
		await settings.getByText('Change time zone', { exact: true }).click();
		await settings.getByLabel('Time zone for this device').fill('UTC');
		await settings.getByRole('button', { name: 'Enroll this device' }).click();
		await expect(settings.getByText('Status: Active')).toBeVisible();
		await settings.getByRole('button', { name: 'Close' }).click();
		await createList(page, 'Groceries');
		await addItem(page, 'milk');
		await setDate(page, 'milk', '2035-01-02');
		await expect(page.locator('.row', { hasText: 'milk' })).toContainText('Tomorrow');
		await page.goto(page.url().split('/list/')[0]);
		await page.getByRole('button', { name: 'Room menu' }).click();
		await page.getByRole('button', { name: 'Personal reminders' }).click();
		settings = page.getByRole('dialog', { name: 'Personal reminders' });
		await expect(settings.getByText('Status: Active')).toBeVisible();
		await settings.getByText('Change device time zone', { exact: true }).click();
		await settings.getByLabel('Device time zone').fill('Pacific/Kiritimati');
		await settings.getByLabel('Confirm time zone change', { exact: false }).check();
		await settings.getByRole('button', { name: 'Save device settings' }).click();
		await expect(settings.getByText('Saved on this device.')).toBeVisible();
		await settings.getByRole('button', { name: 'Close' }).click();
		await page.getByRole('button', { name: /^Due items:/ }).click();
		await expect(
			page.getByRole('dialog', { name: 'Due items' }).getByRole('heading', { name: /^Today/ })
		).toBeVisible();
		await page
			.getByRole('dialog', { name: 'Due items' })
			.getByRole('link', { name: /^milk/ })
			.click();
		await expect(page.locator('.row', { hasText: 'milk' })).toContainText('Today');
	}
);

test.skip(
	'two installations and share link do not leak policy',
	{ tag: '@core', annotation: PAUSED },
	async ({ server, openSession }) => {
		const owner = await openSession('owner', PHONE);
		await signIn(owner, server);
		const settings = await openSettings(owner);
		await settings.getByRole('button', { name: 'Enroll this device' }).click();
		await expect(settings.getByText('Status: Active')).toBeVisible();
		await settings.getByRole('button', { name: 'Close' }).click();
		await createList(owner, 'Groceries');
		await addItem(owner, 'milk');
		await setDate(owner, 'milk', days(10));
		const link = await shareLink(owner);
		const roomUrl = owner.url().split('/list/')[0];
		await owner.getByRole('button', { name: /^Due items:/ }).click();
		await owner
			.getByRole('dialog', { name: 'Due items' })
			.getByRole('button', { name: 'List reminder policy' })
			.click();
		const editor = owner.getByRole('dialog', { name: 'Personal list reminders' });
		await editor.getByLabel('Policy').selectOption('off');
		await editor.getByRole('button', { name: 'Save policy' }).click();
		await expect(editor.getByText('Saved on this device.')).toBeVisible();

		const guest = await openSession('guest', PHONE);
		await guest.goto(link);
		await expect(guest.getByRole('heading', { name: 'Groceries' })).toBeVisible();
		await guest.getByRole('button', { name: /^Due items:/ }).click();
		await expect(guest.getByRole('button', { name: /reminder policy/i })).toHaveCount(0);
		expect((await guest.context().cookies()).some((cookie) => cookie.name.includes('device'))).toBe(
			false
		);

		const second = await openSession('second', PHONE);
		await signIn(second, server);
		await second.goto(roomUrl);
		const settings2 = await openSettings(second);
		await settings2.getByRole('button', { name: 'Enroll this device' }).click();
		await expect(settings2.getByText('Status: Active')).toBeVisible();
		await settings2.getByRole('button', { name: 'Close' }).click();
		await second.getByRole('link', { name: 'Groceries' }).click();
		await second.getByRole('button', { name: /^Due items:/ }).click();
		await second
			.getByRole('dialog', { name: 'Due items' })
			.getByRole('button', { name: 'List reminder policy' })
			.click();
		const secondEditor = second.getByRole('dialog', { name: 'Personal list reminders' });
		await expect(secondEditor.getByLabel('Policy')).toHaveValue('inherit');
		await expect(secondEditor.getByText('Effective source: room')).toBeVisible();
	}
);

test.skip(
	'room policy and enrollment mode stay in sync',
	{ annotation: PAUSED },
	async ({ server, openSession }) => {
		const page = await openSession('owner', PHONE);
		await signIn(page, server);
		await page.getByRole('button', { name: 'Room menu' }).click();
		await page.getByRole('button', { name: 'Personal room reminder policy' }).click();
		const editor = page.getByRole('dialog', { name: 'Personal room reminders' });
		await editor.getByRole('button', { name: 'Open enrollment settings' }).click();
		let settings = page.getByRole('dialog', { name: 'Personal reminders' });
		await expect(settings.getByText('Status: Not enrolled')).toBeVisible();
		await settings.getByRole('button', { name: 'Enroll this device' }).click();
		await expect(settings.getByText('Status: Active')).toBeVisible();
		await settings.getByRole('button', { name: 'Close' }).click();
		await editor.getByLabel('Schedule').selectOption('scheduled');
		await editor.getByRole('button', { name: 'Save policy' }).click();
		await expect(editor.getByText('Saved on this device.')).toBeVisible();
		await editor.getByRole('button', { name: 'Close' }).click();
		await page.getByRole('button', { name: 'Room menu' }).click();
		await page.getByRole('button', { name: 'Personal reminders', exact: true }).click();
		settings = page.getByRole('dialog', { name: 'Personal reminders' });
		await expect(settings.getByLabel('Room reminder mode')).toHaveValue('scheduled');
	}
);

test.skip(
	'preview renders rule and summary at same instant',
	{ annotation: PAUSED },
	async ({ server, openSession }) => {
		const page = await openSession('owner', { ...PHONE, timezoneId: 'UTC' });
		const errors: string[] = [];
		page.on('pageerror', (error) => errors.push(String(error)));
		await signIn(page, server);
		const settings = await openSettings(page);
		await settings.getByText('Change time zone', { exact: true }).click();
		await settings.getByLabel('Time zone for this device').fill('UTC');
		await settings.getByRole('button', { name: 'Enroll this device' }).click();
		await expect(settings.getByText('Status: Active')).toBeVisible();
		await settings.getByRole('button', { name: 'Close' }).click();
		await createList(page, 'Groceries');
		await addItem(page, 'milk');
		await page.getByRole('button', { name: /^milk/ }).click();
		const item = page.getByRole('dialog', { name: 'Edit Item' });
		await item.getByLabel('Date', { exact: true }).fill(days(10));
		await item.getByLabel('Due time (optional)').fill('09:00');
		await item.getByText('Change time zone', { exact: true }).click();
		await item.getByLabel('Time zone', { exact: false }).fill('UTC');
		await item.getByRole('button', { name: 'Save', exact: true }).click();
		await expect(item).toBeHidden();
		await page.getByRole('button', { name: /^Due items:/ }).click();
		await page
			.getByRole('dialog', { name: 'Due items' })
			.getByRole('button', { name: 'Private reminder settings for milk' })
			.click();
		const editor = page.getByRole('dialog', { name: 'Personal item reminders' });
		await editor.getByLabel('Policy').selectOption('replace');
		await editor.getByLabel('Schedule').selectOption('custom');
		await editor.getByLabel('Include daily summary').check();
		await editor.getByRole('button', { name: 'Add relative rule' }).click();
		await editor.getByLabel('Amount before due').fill('0');
		const responsePromise = page.waitForResponse(
			(r) => r.url().endsWith('/reminders/preview') && r.request().method() === 'POST'
		);
		await editor.getByRole('button', { name: 'Preview next five' }).click();
		const response = await responsePromise;
		const entries: { kind: string; instant: string }[] = (await response.json()).entries;
		const collision = entries.find((e) => e.kind === 'rules')!.instant;
		expect(entries.some((e) => e.kind === 'summary' && e.instant === collision)).toBe(true);
		await expect(
			editor.locator('li', { hasText: `rules: original UTC ${collision}` })
		).toBeVisible();
		await expect(
			editor.locator('li', { hasText: `summary: original UTC ${collision}` })
		).toBeVisible();
		await editor.getByLabel('Amount before due').fill('1');
		await editor.getByRole('button', { name: 'Preview next five' }).click();
		await expect(editor.getByRole('heading', { name: 'Preview: item policy' })).toBeVisible();
		await expect(editor.locator('li', { hasText: 'rules: original UTC' })).toBeVisible();
		expect(errors).toEqual([]);
	}
);

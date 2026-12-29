/** Shared timed dates survive offline conflict and undo without inventing UTC. */
import { isDeepStrictEqual } from 'node:util';
import type { Locator, Page } from '@playwright/test';
import {
	NO_WORKER,
	SLOW,
	apiSignIn,
	goOnline,
	memberWithList,
	viewOffline,
	waitUntil
} from './support/app';
import { expect, test } from './support/fixtures';

async function openItem(page: Page) {
	await page.getByRole('button', { name: /^milk/ }).click();
	return page.getByRole('dialog', { name: 'Edit Item' });
}

async function setDue(dialog: Locator, day: string, time: string, zone: string) {
	await dialog.getByLabel('Date', { exact: true }).fill(day);
	await dialog.getByLabel('Due time (optional)').fill(time);
	await dialog.getByText(/^Time zone: /).click();
	await dialog.getByLabel(/Time zone/).fill(zone);
	await dialog.getByRole('button', { name: 'Save' }).click();
	await expect(dialog).toHaveCount(0);
}

test(
	'timed edit conflict save mine retries and reconfirms',
	{ tag: '@all-engines' },
	async ({ server, openSession }) => {
		const [phone, url] = await memberWithList(openSession, server, 'timed-conflict');
		await setDue(await openItem(phone), '2026-10-18', '09:00', 'Europe/Oslo');
		await waitUntil(
			phone,
			() => Boolean(server.query("SELECT due_at FROM items WHERE name='milk'")[0][0]),
			'initial due missing'
		);
		await viewOffline(phone, url);
		await setDue(await openItem(phone), '2026-10-19', '10:30', 'Europe/Paris');
		let dialog = await openItem(phone);
		await dialog.getByText(/^Time zone: /).click();
		await expect(dialog.getByText(/The time will be confirmed when saved/)).toBeVisible();
		await expect(dialog.getByText(/Saved time \(UTC\):/)).toHaveCount(0);
		await dialog.getByRole('button', { name: 'Cancel' }).click();
		const other = await openSession('timed-other', NO_WORKER);
		await apiSignIn(other, server);
		await other.goto(url);
		dialog = await openItem(other);
		await dialog.getByLabel('Description / Notes').fill('other device');
		await dialog.getByRole('button', { name: 'Save' }).click();
		await expect(dialog).toHaveCount(0);
		await waitUntil(
			other,
			() =>
				isDeepStrictEqual(server.query("SELECT description FROM items WHERE name='milk'"), [
					['other device']
				]),
			'other edit missing'
		);
		await goOnline(phone);
		await expect(phone.getByText('1 change was not saved')).toBeVisible(SLOW);
		await phone.getByRole('button', { name: 'Review' }).click();
		await phone
			.getByRole('dialog')
			.getByRole('button', { name: 'Save mine anyway', exact: true })
			.click();
		await waitUntil(
			phone,
			() =>
				isDeepStrictEqual(
					server.query("SELECT date, due_time, due_timezone FROM items WHERE name='milk'"),
					[['2026-10-19', '10:30', 'Europe/Paris']]
				),
			'retry missing',
			20000
		);
		await expect(phone.getByRole('img', { name: 'Not sent yet' })).toHaveCount(0, {
			timeout: 20000
		});
		dialog = await openItem(phone);
		await dialog.getByText(/^Time zone: /).click();
		await expect(dialog.getByText(/Saved time \(UTC\):/)).toBeVisible(SLOW);
	}
);

test(
	'timed delete undo offline reconfirms',
	{ tag: '@all-engines' },
	async ({ server, openSession }) => {
		const [phone, url] = await memberWithList(openSession, server, 'timed-undo');
		await setDue(await openItem(phone), '2026-10-18', '09:00', 'Europe/Oslo');
		await waitUntil(
			phone,
			() => Boolean(server.query("SELECT due_at FROM items WHERE name='milk'")[0][0]),
			'initial due missing'
		);
		const originalUid = server.query("SELECT uid FROM items WHERE name='milk'")[0][0];
		await viewOffline(phone, url);
		await (await openItem(phone)).getByRole('button', { name: 'Delete Item' }).click();
		await phone.getByRole('button', { name: 'Undo' }).click();
		let dialog = await openItem(phone);
		await expect(dialog.getByLabel('Due time (optional)')).toHaveValue('09:00');
		await expect(dialog.getByLabel(/Time zone/)).toHaveValue('Europe/Oslo');
		await dialog.getByText(/^Time zone: /).click();
		await expect(dialog.getByText(/The time will be confirmed when saved/)).toBeVisible();
		await dialog.getByRole('button', { name: 'Cancel' }).click();
		await goOnline(phone);
		await waitUntil(
			phone,
			() => {
				const rows = server.query("SELECT uid FROM items WHERE name='milk'");
				return rows.length > 0 && rows[0][0] !== originalUid;
			},
			'restore missing',
			20000
		);
		await expect(phone.getByRole('img', { name: 'Not sent yet' })).toHaveCount(0, {
			timeout: 20000
		});
		expect(
			server.query("SELECT date, due_time, due_timezone FROM items WHERE name='milk'")
		).toEqual([['2026-10-18', '09:00', 'Europe/Oslo']]);
		expect(server.query("SELECT due_at FROM items WHERE name='milk'")[0][0]).toBeTruthy();
		dialog = await openItem(phone);
		await dialog.getByText(/^Time zone: /).click();
		await expect(dialog.getByText(/Saved time \(UTC\):/)).toBeVisible(SLOW);
	}
);

test(
	'zone case online and offline are sent canonically',
	{ tag: '@all-engines' },
	async ({ server, openSession }) => {
		const [phone, url] = await memberWithList(openSession, server, 'zone-case');
		const sent: { due_timezone: string }[] = [];
		phone.on('request', (request) => {
			if (request.method() === 'POST' && request.url().endsWith('/ops'))
				sent.push(JSON.parse(request.postData()!));
		});
		for (const [spelling, canonical, offline] of [
			['europe/oslo', 'Europe/Oslo', false],
			['eUROPE/oSLO', 'Europe/Oslo', true],
			['utc', 'UTC', true]
		] as const) {
			if (offline) {
				await viewOffline(phone, url);
			}
			const dialog = await openItem(phone);
			await dialog.getByLabel('Date', { exact: true }).fill('2026-10-18');
			await dialog.getByLabel('Due time (optional)').fill('09:00');
			await dialog.getByText(/^Time zone: /).click();
			await dialog.getByLabel(/Time zone/).fill(spelling);
			await expect(dialog.getByText(`Time zone saved as: ${canonical}`)).toBeVisible();
			await dialog.getByRole('button', { name: 'Save' }).click();
			await expect(dialog).toHaveCount(0);
			if (offline) {
				await goOnline(phone);
			}
			await waitUntil(
				phone,
				() => sent.some((op) => op.due_timezone === canonical),
				'canonical payload missing',
				20000
			);
			await waitUntil(
				phone,
				() =>
					isDeepStrictEqual(server.query("SELECT due_timezone FROM items WHERE name='milk'"), [
						[canonical]
					]),
				'server did not accept zone',
				20000
			);
			await expect(phone.getByRole('img', { name: 'Not sent yet' })).toHaveCount(0, {
				timeout: 20000
			});
			await expect(phone.getByText('1 change was not saved')).toHaveCount(0);
			sent.length = 0;
		}
	}
);

test(
	'unchanged confirmed alias is preserved',
	{ tag: '@all-engines' },
	async ({ server, openSession }) => {
		const [phone] = await memberWithList(openSession, server, 'zone-alias');
		const result = await phone.evaluate(async (slug) => {
			const base = `/api/v1/rooms/${encodeURIComponent(slug)}`;
			const feed = await (await fetch(`${base}/changes?since=0`)).json();
			const item = feed.items.find((item: { name: string }) => item.name === 'milk');
			const response = await fetch(`${base}/ops`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					type: 'item.edit',
					op_id: crypto.randomUUID(),
					list_uid: item.list_uid,
					item_uid: item.uid,
					name: item.name,
					description: item.description,
					base_seq: item.changed_seq,
					date: '2026-10-18',
					due_time: '09:00',
					due_timezone: 'US/Eastern'
				})
			});
			return response.status;
		}, server.roomSlug);
		expect(result).toBe(200);
		await phone.reload();
		await phone.evaluate(() => {
			const Original = Intl.DateTimeFormat;
			Intl.DateTimeFormat = Object.assign(function (
				locale?: Intl.LocalesArgument,
				options?: Intl.DateTimeFormatOptions
			) {
				if (options?.timeZone === 'US/Eastern') throw new RangeError('unavailable zone');
				return new Original(locale, options);
			}, Original);
		});
		const dialog = await openItem(phone);
		await expect(dialog.getByLabel(/Time zone/)).toHaveValue('US/Eastern');
		await dialog.getByText(/^Time zone: /).click();
		await expect(dialog.getByText(/Saved time \(UTC\):/)).toBeVisible();
		const original = server.query(
			"SELECT due_timezone, due_at, due_cycle FROM items WHERE name='milk'"
		)[0];
		await dialog.getByLabel('Description / Notes').fill('renamed details');
		await dialog.getByRole('button', { name: 'Save' }).click();
		await expect(dialog).toHaveCount(0);
		await waitUntil(
			phone,
			() =>
				isDeepStrictEqual(server.query("SELECT description FROM items WHERE name='milk'"), [
					['renamed details']
				]),
			'edit missing'
		);
		expect(
			server.query("SELECT due_timezone, due_at, due_cycle FROM items WHERE name='milk'")[0]
		).toEqual(original);
	}
);

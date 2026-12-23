/**
 * Svelte: a stale room or share page cannot write after a list or room is deleted.
 *
 * The stale page's live stream is held back, so it does not learn about the
 * delete and really sends its action. The test then checks the server's answer, the page and the database.
 */
import type { Page } from '@playwright/test';
import {
	PHONE,
	addItem,
	createList,
	holdLiveUpdates,
	roomAppUrl,
	shareLink,
	signIn
} from './support/app';
import { expect, test } from './support/fixtures';
import type { TestServer } from './support/server';
import type { OpenSession } from './support/sessions';
import { RESET_MESSAGE, withoutShareSheet } from './support/steps';

const OPS = /\/api\/v1\/(rooms|share)\/[^/]+\/ops$/;

const CHANGES = /\/api\/v1\/(rooms|share)\/[^/]+\/changes/;

/** Get the action ready; return the step that sends it. */
async function prepareAction(page: Page, action: string) {
	if (action === 'add') {
		await page.getByLabel('Add or Search').fill('forbidden');
		return () => page.getByLabel('Add or Search').press('Enter');
	}
	if (action === 'edit') {
		await page.getByRole('button', { name: 'milk', exact: true }).click();
		const dialog = page.getByRole('dialog');
		await dialog.getByLabel('Item Name').fill('forbidden');
		return () => dialog.getByRole('button', { name: 'Save' }).click();
	}
	if (action === 'toggle') {
		return () => page.getByRole('checkbox', { name: 'milk' }).click();
	}
	if (action === 'quantity') {
		await page.getByRole('button', { name: 'Options' }).click();
		await page.getByRole('switch', { name: 'Show quantities' }).check();
		return () => page.getByRole('button', { name: 'More milk' }).click();
	}
	if (action === 'tag') {
		await page.getByRole('button', { name: 'Options' }).click();
		await page.getByRole('button', { name: 'Tags' }).click();
		await page.getByLabel('Add tag').fill('forbidden');
		return () => page.getByLabel('Add tag').press('Enter');
	}
	if (action === 'undo') {
		// This page's own delete is answered with a new seq, so the page then
		// reads the changes. The member's delete must wait for that read: once
		// the list is gone, the read gets 401 and the page stops editing, so
		// Undo would be disabled. The live stream is held, so this read is the
		// page's only chance to learn of the delete.
		await page.getByRole('button', { name: 'Options' }).click();
		const savedPromise = page.waitForResponse(CHANGES);
		const saved2Promise = page.waitForResponse(OPS);
		await page.getByRole('button', { name: 'Delete milk' }).click();
		await savedPromise;
		await saved2Promise;
		await expect(page.getByRole('button', { name: 'Undo' })).toBeVisible();
		return () => page.getByRole('button', { name: 'Undo' }).click();
	}
	throw new Error(action);
}

/** The room's list page (signed in) or the list's share page. */
async function openStalePage(
	member: Page,
	openSession: OpenSession,
	server: TestServer,
	role: string
): Promise<Page> {
	let stale;
	if (role === 'room') {
		stale = await openSession('stale', PHONE);
		await signIn(stale, server);
		await holdLiveUpdates(stale);
		await stale.getByRole('link', { name: 'Groceries' }).click();
	} else {
		const link = await shareLink(member);
		stale = await openSession('stale', PHONE);
		await holdLiveUpdates(stale);
		await stale.goto(link);
	}
	await expect(stale.getByRole('checkbox', { name: 'milk' })).toBeVisible();
	return stale;
}

async function setup(openSession: OpenSession, server: TestServer): Promise<Page> {
	const member = await withoutShareSheet(await openSession('member', PHONE));
	await signIn(member, server);
	await createList(member, 'Groceries');
	await addItem(member, 'milk');
	return member;
}

/** Send the action; it must reach the server and be refused. */
async function sendStaleAction(
	stale: Page,
	fire: () => Promise<void>,
	role: string
): Promise<void> {
	const answerPromise = stale.waitForResponse(OPS);
	await fire();
	const answer = await answerPromise;
	if (role === 'room') {
		expect(answer.status()).toBe(200);
		expect((await answer.json()).status).toBe('rejected');
	} else {
		expect(answer.status()).toBe(401);
	}
}

// Each action runs in every engine, with the room and share pages alternated
// per engine. WebKit takes Chromium's role.
// Firefox runs the other role for each action, so all engines stay.
for (const [action, chromiumRole] of [
	['add', 'room'],
	['edit', 'public'],
	['toggle', 'room'],
	['quantity', 'public'],
	['tag', 'room'],
	['undo', 'public']
] as const) {
	test(
		`stale page cannot write after list deletion (${action}, ${chromiumRole})`,
		{ tag: '@all-engines' },
		async ({ server, openSession, browser }) => {
			const otherRole = chromiumRole === 'room' ? 'public' : 'room';
			const role = { chromium: chromiumRole, firefox: otherRole, webkit: chromiumRole }[
				browser.browserType().name() as 'chromium' | 'firefox' | 'webkit'
			];
			const member = await setup(openSession, server);
			const stale = await openStalePage(member, openSession, server, role);

			// The delete waits in its confirm dialog, so the action follows it quickly
			// (an Undo lasts only 5 s).
			await member.goto(roomAppUrl(server));
			await member.getByRole('button', { name: 'Delete Groceries' }).click();
			const fire = await prepareAction(stale, action);
			await member.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
			await expect(member.getByText("Deleted 'Groceries'")).toBeVisible();
			expect(server.query("SELECT id FROM lists WHERE name = 'Groceries'")).toEqual([]);

			await sendStaleAction(stale, fire, role);
			await expect(stale.getByLabel('Add or Search')).toHaveCount(0);
			if (role === 'room') {
				await expect(stale.getByText('This list was deleted.')).toBeVisible();
				await stale.getByRole('link', { name: 'Back to room' }).click();
				await expect(stale).toHaveURL(roomAppUrl(server));
			} else {
				await expect(stale.getByText(RESET_MESSAGE)).toBeVisible();
				await expect(stale.getByRole('link', { name: 'Back to room' })).toHaveCount(0);
			}
			expect(server.query("SELECT id FROM items WHERE name = 'forbidden'")).toEqual([]);
			expect(server.query('SELECT COUNT(*) FROM items')).toEqual([[0]]);
			expect(server.query("SELECT id FROM lists WHERE name = 'Groceries'")).toEqual([]);
		}
	);
}

for (const role of ['room', 'public'] as const) {
	test(`stale page after room deletion has no room navigation (${role})`, async ({
		server,
		openSession
	}) => {
		const member = await setup(openSession, server);
		const stale = await openStalePage(member, openSession, server, role);
		const fire = await prepareAction(stale, 'add');

		await member.goto(roomAppUrl(server));
		await member.getByRole('button', { name: 'Room menu' }).click();
		await member.getByRole('button', { name: 'Delete Room' }).click();
		await member.getByLabel('Enter Room Password to Confirm').fill(server.password);
		await member.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
		await expect(member.getByText('Room deleted')).toBeVisible();
		expect(server.query("SELECT id FROM rooms WHERE name = 'Home'")).toEqual([]);

		const answerPromise = stale.waitForResponse(OPS);
		await fire();
		const answer = await answerPromise;
		expect(answer.status()).toBe(401);
		await expect(stale.getByLabel('Add or Search')).toHaveCount(0);
		await expect(stale.getByRole('link', { name: 'Back to room' })).toHaveCount(0);
		if (role === 'room') {
			await expect(stale.getByLabel('Room Password')).toBeVisible();
		} else {
			await expect(stale.getByText(RESET_MESSAGE)).toBeVisible();
		}
		expect(server.query("SELECT id FROM items WHERE name = 'forbidden'")).toEqual([]);
	});
}

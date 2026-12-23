/**
 * Svelte hide-done settings: every mode, shared live between viewers.
 *
 * A room member and a share-link visitor change the settings of one list; both
 * see each change, hidden items stay searchable, and the numbers are kept when
 * the switch goes off and on again. Day boundaries are covered by unit tests.
 */
import type { Page } from '@playwright/test';
import { PHONE, apiSeed, apiSignIn, dismissToasts, openList, shareLink } from './support/app';
import { expect, test } from './support/fixtures';
import type { TestServer } from './support/server';
import { withoutShareSheet } from './support/steps';

const SAVED = /\/api\/v1\/(rooms|share)\/[^/]+\/ops$/;

function milk(page: Page) {
	return page.getByRole('checkbox', { name: 'milk' });
}

function mode(page: Page, name: string) {
	return page.getByRole('radio', { name: name });
}

function settings(server: TestServer) {
	return server.query(
		"SELECT hide_done_mode, hide_done_age_days, hide_done_recent_count FROM lists WHERE name = 'Groceries'"
	)[0];
}

/** Tap a mode; the radio itself is hidden under its label. */
async function choose(page: Page, name: string): Promise<void> {
	const savedPromise = page.waitForResponse(SAVED);
	await page.locator('fieldset label').filter({ hasText: name }).click();
	await savedPromise;
	await expect(mode(page, name)).toBeChecked();
}

async function saveCount(page: Page, label: string, value: string): Promise<void> {
	const field = page.getByLabel(label);
	await field.fill(value);
	const savedPromise = page.waitForResponse(SAVED);
	await field.press('Tab');
	await savedPromise;
}

test('hide done modes history and shared updates', async ({ server, openSession }) => {
	const member = await withoutShareSheet(await openSession('member', PHONE));
	const visitor = await openSession('visitor', PHONE);
	await apiSignIn(member, server);
	await openList(
		member,
		(await apiSeed(member, server, { Groceries: ['milk'] })).Groceries,
		'Groceries'
	);
	await milk(member).check();
	await expect(milk(member)).toBeChecked();

	await visitor.goto(await shareLink(member));
	await expect(milk(visitor)).toBeChecked();
	await member.getByRole('button', { name: 'Options' }).click();
	const toggle = member.getByRole('switch', { name: 'Hide checked-off items' });
	await expect(toggle).not.toBeChecked();
	expect(settings(server)).toEqual(['off', 7, 10]);

	// "All": the checked item goes for both viewers.
	const savedPromise = member.waitForResponse(SAVED);
	await toggle.check();
	await savedPromise;
	await expect(milk(member)).toHaveCount(0);
	await expect(milk(visitor)).toHaveCount(0);
	expect(settings(server)[0]).toBe('all');

	// A hidden item is still found, and adding it brings it back unchecked.
	await visitor.getByLabel('Add or Search').fill('milk');
	await visitor
		.getByRole('listbox', { name: 'Suggestions' })
		.getByRole('option', { name: 'milk' })
		.click();
	await expect(visitor.getByText('Restored milk!')).toBeVisible();
	await expect(milk(visitor)).not.toBeChecked();
	await expect(milk(member)).not.toBeChecked();

	// "After X days": a fresh check stays visible; zero is rejected.
	await visitor.getByRole('button', { name: 'Options' }).click();
	await choose(visitor, 'After X days');
	await expect(visitor.getByLabel('Days before hiding')).toHaveValue('7');
	await expect(mode(member, 'After X days')).toBeChecked();
	expect(settings(server)[0]).toBe('age');
	await milk(visitor).check();
	await expect(milk(visitor)).toBeChecked();
	await expect(milk(member)).toBeChecked();
	let field = visitor.getByLabel('Days before hiding');
	await expect(field).toHaveAttribute('min', '1');
	await field.fill('0');
	await field.press('Tab');
	await expect(field).toHaveValue('7');
	await expect(visitor.getByText('Enter a whole number between 1 and 100000.')).toBeVisible();
	expect(settings(server)).toEqual(['age', 7, 10]);
	await expect(milk(visitor)).toBeVisible();
	await expect(milk(member)).toBeVisible();
	await saveCount(visitor, 'Days before hiding', '1');
	await expect(milk(visitor)).toBeVisible();
	await expect(milk(member)).toBeVisible();

	// "Keep last X": zero is rejected; one keeps the newest checked item.
	await choose(visitor, 'Keep last X');
	await expect(mode(member, 'Keep last X')).toBeChecked();
	await expect(mode(member, 'After X days')).not.toBeChecked();
	await expect(visitor.getByLabel('Checked items to keep')).toHaveValue('10');
	field = visitor.getByLabel('Checked items to keep');
	await expect(field).toHaveAttribute('min', '1');
	await field.fill('0');
	await field.press('Tab');
	await expect(field).toHaveValue('10');
	expect(settings(server)).toEqual(['recent', 1, 10]);
	await saveCount(visitor, 'Checked items to keep', '1');
	await expect(milk(visitor)).toBeVisible();
	await expect(milk(member)).toBeVisible();

	// Off shows everything; on again starts at "All" and keeps the numbers.
	const visitorSwitch = visitor.getByRole('switch', { name: 'Hide checked-off items' });
	await dismissToasts(visitor);
	const saved2Promise = visitor.waitForResponse(SAVED);
	await visitorSwitch.uncheck();
	await saved2Promise;
	await expect(milk(visitor)).toBeVisible();
	await expect(milk(member)).toBeVisible();
	const saved3Promise = visitor.waitForResponse(SAVED);
	await visitorSwitch.check();
	await saved3Promise;
	await expect(milk(visitor)).toHaveCount(0);
	await expect(mode(member, 'All')).toBeChecked();
	expect(settings(server)).toEqual(['all', 1, 1]);
});

/**
 * Svelte share links: view and edit a list by its link, reset the link.
 *
 * A visitor without the room password opens the link, edits the list and never
 * gets into the room. A reset
 * stops the old link at once, also for an edit or undo the visitor sends after
 * it.
 */
import { isDeepStrictEqual } from 'node:util';
import type { Page } from '@playwright/test';
import {
	PHONE,
	addItem,
	addListTag,
	apiSeed,
	apiSignIn,
	appUrl,
	createList,
	holdLiveUpdates,
	itemNames,
	openList,
	shareLink,
	signIn,
	waitUntil
} from './support/app';
import { expect, test } from './support/fixtures';
import type { TestServer } from './support/server';
import { RESET_MESSAGE, UNAVAILABLE_MESSAGE, resetLink, withoutShareSheet } from './support/steps';

function listTags(server: TestServer): string[] {
	return JSON.parse(server.query('SELECT list_tags FROM lists')[0][0]);
}

function shareToken(server: TestServer): string {
	return server.query("SELECT share_token FROM lists WHERE name = 'Groceries'")[0][0];
}

test('repeated resets each confirm and rotate the link', async ({ server, openSession }) => {
	const member = await withoutShareSheet(await openSession('member', PHONE));
	await apiSignIn(member, server);
	await openList(member, (await apiSeed(member, server, { Groceries: [] })).Groceries, 'Groceries');
	const original = shareToken(server);

	await resetLink(member);
	const first = shareToken(server);
	await resetLink(member);
	const second = shareToken(server);

	expect(new Set([original, first, second]).size).toBe(3);
});

test(
	'visitor views and edits by link and reset stops it',
	{ tag: ['@smoke', '@all-engines', '@core'] },
	async ({ server, openSession }) => {
		const member = await withoutShareSheet(await openSession('member', PHONE));
		const visitor = await withoutShareSheet(await openSession('visitor', PHONE));
		await signIn(member, server);
		const listUrl = await createList(member, 'Groceries');
		await addItem(member, 'milk');

		const link = await shareLink(member);
		expect(link.endsWith(`/share/${shareToken(server)}`)).toBe(true);

		// The visitor sees and edits the list, both ways live.
		await visitor.goto(link);
		await expect(visitor.getByRole('heading', { name: 'Groceries' })).toBeVisible();
		await expect(itemNames(visitor)).toHaveText(['milk']);
		await expect(visitor.getByRole('link', { name: 'Back to room' })).toHaveCount(0);
		await visitor.getByRole('button', { name: 'List menu' }).click();
		await expect(visitor.getByRole('button', { name: 'Share List' })).toBeVisible();
		await expect(visitor.getByRole('button', { name: 'Reset share link' })).toHaveCount(0);
		await visitor.keyboard.press('Escape');
		await addItem(visitor, 'bread');
		await expect(itemNames(member)).toHaveText(['bread', 'milk']);
		await addItem(member, 'eggs');
		await expect(itemNames(visitor)).toHaveText(['bread', 'eggs', 'milk']);

		// Tags too, as on the public page.
		await addListTag(visitor, 'produce');
		await expect(
			visitor
				.getByRole('list', { name: 'Tags' })
				.getByRole('button', { name: 'produce', exact: true })
		).toBeVisible();
		await waitUntil(
			visitor,
			() => isDeepStrictEqual(listTags(server), ['produce']),
			'tag not saved'
		);

		const tag = visitor
			.getByRole('list', { name: 'Tags' })
			.getByRole('button', { name: 'produce', exact: true });
		await tag.click();
		const card = visitor.getByRole('dialog', { name: 'Edit Tag' });
		const answerPromise = visitor.waitForResponse(/\/api\/v1\/share\/.*\/ops$/);
		await card.getByRole('button', { name: 'Delete tag' }).click();
		const answer = await answerPromise;
		expect(answer.ok()).toBe(true);
		await expect(visitor.getByText('Deleted tag produce', { exact: true })).toBeVisible();
		await expect(tag).toHaveCount(0);
		await waitUntil(visitor, () => isDeepStrictEqual(listTags(server), []), 'tag delete not saved');

		// The visitor shares the same link.
		expect(await shareLink(visitor)).toEqual(link);

		// Cancel keeps the link.
		await member.getByRole('button', { name: 'List menu' }).click();
		await member.getByRole('button', { name: 'Reset share link' }).click();
		await member.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
		expect(await shareLink(member)).toEqual(link);

		// Reset: the open visitor page learns it at once.
		await resetLink(member);
		await expect(visitor.getByText(RESET_MESSAGE)).toBeVisible();
		await expect(itemNames(visitor)).toHaveCount(0);
		await expect(visitor.getByLabel('Add or Search')).toHaveCount(0);
		await visitor.goto(link);
		await expect(visitor.getByText(UNAVAILABLE_MESSAGE)).toBeVisible();
		await expect(visitor.getByText('milk')).toHaveCount(0);

		// The new link works; the member keeps room access.
		const newLink = await shareLink(member);
		expect(newLink).not.toEqual(link);
		await visitor.goto(newLink);
		await addItem(visitor, 'apples');
		await expect(itemNames(member)).toHaveText(['apples', 'bread', 'eggs', 'milk']);
		expect(member.url()).toEqual(listUrl);

		// A share link never opens the room.
		await visitor.goto(appUrl(server, `room/${server.roomSlug}`));
		await expect(visitor.getByLabel('Room Password')).toBeVisible();
		await expect(visitor.getByRole('link', { name: 'Groceries' })).toHaveCount(0);
	}
);

test(
	'writes sent after a reset change nothing',
	{ tag: '@core' },
	async ({ server, openSession }) => {
		const member = await withoutShareSheet(await openSession('member', PHONE));
		const visitor = await openSession('visitor', PHONE);
		await apiSignIn(member, server);
		await openList(
			member,
			(await apiSeed(member, server, { Groceries: ['undo target'] })).Groceries,
			'Groceries'
		);
		const link = await shareLink(member);

		// Undo of a delete, after the reset.
		await holdLiveUpdates(visitor);
		await visitor.goto(link);
		await visitor.getByRole('button', { name: 'Options' }).click();
		await visitor.getByRole('button', { name: 'Delete undo target' }).click();
		await expect(visitor.getByText('Deleted undo target')).toBeVisible();
		await expect(itemNames(member)).toHaveCount(0);
		await resetLink(member);
		const undone = visitor.waitForResponse(/\/api\/v1\/share\/.*\/ops$/);
		await visitor.getByRole('button', { name: 'Undo' }).click();
		expect((await undone).status()).toBe(401);
		await expect(visitor.getByText(RESET_MESSAGE)).toBeVisible();
		expect(server.query('SELECT name FROM items')).toEqual([]);

		// A new item, after the next reset.
		const second = await openSession('second visitor', PHONE);
		await holdLiveUpdates(second);
		await second.goto(await shareLink(member));
		await second.getByLabel('Add or Search').fill('forbidden add');
		await resetLink(member);
		const added = second.waitForResponse(/\/api\/v1\/share\/.*\/ops$/);
		await second.getByLabel('Add or Search').press('Enter');
		expect((await added).status()).toBe(401);
		await expect(second.getByText(RESET_MESSAGE)).toBeVisible();
		expect(server.query('SELECT name FROM items')).toEqual([]);

		// Room access is unchanged.
		await addItem(member, 'room still works');
		expect(server.query('SELECT name FROM items')).toEqual([['room still works']]);
	}
);

test('room menu shares the room link', async ({ server, openSession }) => {
	const member = await withoutShareSheet(await openSession('member', PHONE));
	await signIn(member, server);
	await member.getByRole('button', { name: 'Room menu' }).click();
	await member.getByRole('button', { name: 'Share Room' }).click();
	const dialog = member.getByRole('dialog');
	await expect(dialog.getByRole('heading', { name: 'Share this room' })).toBeVisible();
	await expect(dialog.getByText('The recipient will also need the room password.')).toBeVisible();
	await expect(dialog.getByRole('textbox', { name: 'Link' })).toHaveValue(
		appUrl(server, `room/${server.roomSlug}`)
	);
	await dialog.getByRole('button', { name: 'Close' }).click();
	await expect(dialog).toHaveCount(0);
});

test('edits and tags sent after a reset change nothing', async ({ server, openSession }) => {
	const member = await withoutShareSheet(await openSession('member', PHONE));
	await apiSignIn(member, server);
	await openList(
		member,
		(await apiSeed(member, server, { Groceries: ['milk'] })).Groceries,
		'Groceries'
	);

	// An item edit from a dialog that was open during the reset.
	const editor = await openSession('editor', PHONE);
	await holdLiveUpdates(editor);
	await editor.goto(await shareLink(member));
	await editor.getByRole('button', { name: 'milk', exact: true }).click();
	await editor.getByRole('dialog').getByLabel('Item Name').fill('forbidden edit');
	await resetLink(member);
	const edited = editor.waitForResponse(/\/api\/v1\/share\/.*\/ops$/);
	await editor.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
	expect((await edited).status()).toBe(401);
	await expect(editor.getByText(RESET_MESSAGE)).toBeVisible();
	expect(server.query('SELECT name FROM items')).toEqual([['milk']]);

	// A new tag typed before the next reset and sent after it.
	const tagger = await openSession('tagger', PHONE);
	await holdLiveUpdates(tagger);
	await tagger.goto(await shareLink(member));
	await tagger.getByRole('button', { name: 'Options' }).click();
	await tagger.getByRole('button', { name: 'Tags' }).click();
	await tagger.getByLabel('Add tag').fill('revoked tag');
	await resetLink(member);
	const tagged = tagger.waitForResponse(/\/api\/v1\/share\/.*\/ops$/);
	await tagger.getByLabel('Add tag').press('Enter');
	expect((await tagged).status()).toBe(401);
	await expect(tagger.getByText(RESET_MESSAGE)).toBeVisible();
	expect(JSON.parse(server.query('SELECT list_tags FROM lists')[0][0])).toEqual([]);

	// The new link can add a tag.
	await tagger.goto(await shareLink(member));
	await addListTag(tagger, 'current tag');
	await expect(
		tagger
			.getByRole('list', { name: 'Tags' })
			.getByRole('button', { name: 'current tag', exact: true })
	).toBeVisible();
	await waitUntil(
		tagger,
		() => isDeepStrictEqual(listTags(server), ['current tag']),
		'tag not saved'
	);
	expect(JSON.parse(server.query('SELECT list_tags FROM lists')[0][0])).toEqual(['current tag']);
});

test('a room member gets the way back and can reset on the share page', async ({
	server,
	openSession
}) => {
	// Decision 146: a browser with room access sees both.
	const member = await withoutShareSheet(await openSession('member', PHONE));
	const visitor = await openSession('visitor', PHONE);
	await apiSignIn(member, server);
	await openList(
		member,
		(await apiSeed(member, server, { Groceries: ['milk'] })).Groceries,
		'Groceries'
	);
	const link = await shareLink(member);

	// The member opens the link: the back arrow and the reset are there.
	await member.goto(link);
	await expect(member.getByRole('heading', { name: 'Groceries' })).toBeVisible();
	const back = member.getByRole('link', { name: 'Back to room' });
	await expect(back).toBeVisible();
	await member.getByRole('button', { name: 'List menu' }).click();
	await expect(member.getByRole('button', { name: 'Reset share link' })).toBeVisible();
	await member.keyboard.press('Escape');
	await back.click();
	await expect(member).toHaveURL(new RegExp(`/room/${server.roomSlug}$`));
	await expect(member.getByRole('link', { name: 'Groceries' })).toBeVisible();

	// Reset from the share page: the old link stops, the page follows the new one.
	await visitor.goto(link);
	await expect(itemNames(visitor)).toHaveText(['milk']);
	await member.goto(link);
	await resetLink(member);
	await expect(member).toHaveURL(/\/share\/[A-Za-z0-9_-]{43}$/);
	expect(member.url().endsWith(link.split('/').at(-1)!)).toBe(false);
	expect(member.url().endsWith(shareToken(server))).toBe(true);
	await expect(itemNames(member)).toHaveText(['milk']);
	await expect(member.getByRole('link', { name: 'Back to room' })).toBeVisible();
	await expect(visitor.getByText(RESET_MESSAGE)).toBeVisible();
	await addItem(member, 'bread');
	expect(server.query('SELECT name FROM items ORDER BY name')).toEqual([['bread'], ['milk']]);
});

test(
	'without room access the share page reveals nothing about the room',
	{ tag: '@core' },
	async ({ server, openSession }) => {
		const member = await withoutShareSheet(await openSession('member', PHONE));
		const visitor = await openSession('visitor', PHONE);
		await apiSignIn(member, server);
		await openList(
			member,
			(await apiSeed(member, server, { Groceries: [] })).Groceries,
			'Groceries'
		);
		const link = await shareLink(member);
		const slug = server.roomSlug;

		async function checkHidden(page: Page, answers: Promise<string>[]): Promise<void> {
			await expect(page.getByRole('heading', { name: 'Groceries' })).toBeVisible();
			await expect(page.getByRole('link', { name: 'Back to room' })).toHaveCount(0);
			await page.getByRole('button', { name: 'List menu' }).click();
			await expect(page.getByRole('button', { name: 'Share List' })).toBeVisible();
			await expect(page.getByRole('button', { name: 'Reset share link' })).toHaveCount(0);
			await page.keyboard.press('Escape');
			const seen = await Promise.all(answers);
			expect(seen).not.toEqual([]);
			expect(
				seen.some((pageText) => pageText.includes(slug)),
				'room slug leaked'
			).toBe(false);
			expect(
				seen.some((pageText) => pageText.includes('"Home"')),
				'room name leaked'
			).toBe(false);
			expect(await page.content()).not.toContain(slug);
			expect(await page.locator(`a[href*='${slug}']`).count()).toBe(0);
		}

		/** Every answer the page gets, except the live stream, which never ends. */
		function answersOf(page: Page): Promise<string>[] {
			const answers: Promise<string>[] = [];
			page.on('response', (response) => {
				const url = response.url();
				if ((url.includes('/api/') && !url.endsWith('/events')) || url === link)
					answers.push(response.text());
			});
			return answers;
		}

		// A browser that never had the room cookie.
		const answers = answersOf(visitor);
		await visitor.goto(link);
		await checkHidden(visitor, answers);

		// A member whose cookie is gone (as after sign-out or a password change).
		await member.context().clearCookies();
		const stale = answersOf(member);
		await member.goto(link);
		await checkHidden(member, stale);
	}
);

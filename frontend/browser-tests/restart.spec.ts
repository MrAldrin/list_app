/**
 * Svelte: room access, share links and open pages survive a server restart.
 *
 * The server restarts with the same database; the browsers keep their cookies.
 * An open page reconnects its live stream without a reload.
 */
import { PHONE, addItem, appUrl, createList, itemNames, shareLink, signIn } from './support/app';
import { expect, test } from './support/fixtures';
import { withoutShareSheet } from './support/steps';

// A restart takes a few seconds, and the stream retries after 1, 2 and 5 s.
const RECONNECT_TIMEOUT = 30_000;

test(
	'remembered room and share link survive a restart',
	{ tag: '@own-server' },
	async ({ server, openSession }) => {
		const member = await withoutShareSheet(await openSession('member', PHONE));
		const visitor = await openSession('visitor', PHONE);
		await signIn(member, server);
		await createList(member, 'Groceries');
		await addItem(member, 'milk');
		const link = await shareLink(member);

		for (const page of [member, visitor]) {
			await page.goto('about:blank');
		}
		await server.restart();

		// The start page still goes to the room, without the password.
		await member.goto(appUrl(server));
		await expect(member.getByRole('link', { name: 'Groceries' })).toBeVisible();
		await expect(member.getByLabel('Room Password')).toHaveCount(0);
		await member.getByRole('link', { name: 'Groceries' }).click();
		await expect(itemNames(member)).toHaveText(['milk']);
		expect(await shareLink(member)).toEqual(link);

		// The share link still works, live both ways.
		await visitor.goto(link);
		await addItem(visitor, 'after restart');
		await expect(itemNames(member)).toHaveText(['after restart', 'milk']);
	}
);

test(
	'open list page recovers after a restart',
	{ tag: ['@all-engines', '@own-server'] },
	async ({ server, openSession }) => {
		const member = await withoutShareSheet(await openSession('member', PHONE));
		const visitor = await openSession('visitor', PHONE);
		await signIn(member, server);
		const listUrl = await createList(member, 'Groceries');
		await addItem(member, 'before restart');
		const link = await shareLink(member);
		await member.evaluate('window.testDocumentBeforeRestart = true');

		// The member's page stays open through the restart.
		await server.restart();
		await visitor.goto(link);
		await expect(itemNames(visitor)).toHaveText(['before restart']);
		await addItem(visitor, 'from visitor after restart');
		await expect(itemNames(member)).toHaveText(['before restart', 'from visitor after restart'], {
			timeout: RECONNECT_TIMEOUT
		});
		// Same page, no reload; and it can still write.
		expect(member.url()).toEqual(listUrl);
		expect(await member.evaluate('window.testDocumentBeforeRestart === true')).toBe(true);
		await addItem(member, 'member after restart');
		await expect(itemNames(visitor)).toHaveCount(3);
		expect(server.query('SELECT name FROM items ORDER BY name')).toEqual([
			['before restart'],
			['from visitor after restart'],
			['member after restart']
		]);
	}
);

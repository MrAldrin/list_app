/** Opt-in check in a running Android emulator. Guide: docs/android-emulator-testing.md. */
import type { Browser, Page } from '@playwright/test';
import { test as base, expect } from '../browser-tests/support/fixtures';
import { TestServer } from '../browser-tests/support/server';
import {
	adb,
	CHROME_MENU,
	installedWebappId,
	LAUNCHER,
	launchInstalledWebapp,
	listrIconPositions,
	openInChrome,
	removeOnlyShortcut,
	requireEmulator,
	tapControl,
	waitForPage,
	waitForText,
	withChrome
} from './emulator';

/** The emulator reaches the test server at localhost, which is a secure address for Chrome. */
const onAndroid = (url: string) => url.replace('127.0.0.1', 'localhost');

const test = base.extend<{ androidServer: TestServer }>({
	androidServer: async ({ tmpPath }, use) => {
		requireEmulator();
		const server = await TestServer.create(tmpPath);
		server.env.LISTR_TS_ORIGIN = onAndroid(server.url);
		const port = `tcp:${server.port}`;
		try {
			await server.start();
			// Forwards only this disposable server, not production or a developer database.
			adb('reverse', port, port);
			try {
				await use(server);
			} finally {
				removeOnlyShortcut(onAndroid(server.roomUrl));
				adb('reverse', '--remove', port);
			}
		} finally {
			await server.stop();
		}
		expect(server.log()).not.toMatch(/Unexpected API error|"logLevel":"(ERROR|FATAL)"/);
	}
});

const pagesAt = (browser: Browser, url: string) =>
	browser
		.contexts()
		.flatMap((context) => context.pages())
		.filter((page) => page.url() === url);

async function expectPasswordPrompt(page: Page): Promise<void> {
	await expect(page.getByLabel('Room Password', { exact: true })).toBeVisible();
	await expect(page.getByRole('button', { name: 'Add New List' })).toHaveCount(0);
}

async function openRoomPrompt(url: string): Promise<void> {
	await openInChrome(url);
	// Android's own tools see only "Web View", so read the page through the debugger.
	await withChrome(async (browser) => {
		await waitForPage(browser, url);
		const pages = pagesAt(browser, url);
		expect(pages).toHaveLength(1);
		const [page] = pages;
		await expect(
			page.getByRole('heading', { name: 'Enter Room Password', exact: true })
		).toBeVisible();
		await expectPasswordPrompt(page);
		await expect(page.getByText('Admin Login', { exact: true })).toHaveCount(0);
	});
}

test('Android Chrome opens a private room without signing in', async ({ androidServer }) => {
	await openRoomPrompt(onAndroid(androidServer.roomUrl));
});

test('installing from the password prompt gives no access by itself', async ({ androidServer }) => {
	const url = onAndroid(androidServer.roomUrl);
	const before = await listrIconPositions();
	await openRoomPrompt(url);
	await tapControl(CHROME_MENU);
	await tapControl('Add to Home screen');
	await tapControl('Install');
	await waitForText('Install app');
	await tapControl('com.android.chrome:id/positive_button');
	// Chrome 124 can wait up to 60 seconds for a WebAPK response before it offers to pin
	// the standalone app. Do not choose Create shortcut.
	await tapControl('Add to home screen', { seconds: 90, inPackage: LAUNCHER });
	await installedWebappId(url);
	const after = await listrIconPositions();
	expect(after).toEqual(expect.arrayContaining(before));
	const added = after.filter((position) => !before.includes(position));
	expect(added).toHaveLength(1);
	const [position] = added;
	await launchInstalledWebapp(url, position);

	await withChrome(async (browser) => {
		const installed: Page[] = [];
		for (const page of pagesAt(browser, url))
			if (await page.evaluate(() => matchMedia('(display-mode: standalone)').matches))
				installed.push(page);
		expect(installed).toHaveLength(1);
		const [page] = installed;
		const addList = page.getByRole('button', { name: 'Add New List' });
		await expectPasswordPrompt(page);
		await page.getByLabel('Room Password', { exact: true }).fill(androidServer.password);
		await page.getByRole('button', { name: 'Enter', exact: true }).click();
		await expect(addList).toBeVisible();
		await launchInstalledWebapp(url, position);
		await page.reload();
		await expect(addList).toBeVisible();

		// The tunnel of adb can keep open connections alive after its mapping is gone. Stop
		// the server too, so that the request really fails. Then restore all three.
		const port = `tcp:${androidServer.port}`;
		await androidServer.stop();
		try {
			adb('reverse', '--remove', port);
			adb('shell', 'cmd', 'connectivity', 'airplane-mode', 'enable');
			const reached = await page.evaluate(() =>
				fetch('/manifest.json', { cache: 'no-store' }).then(
					() => true,
					() => false
				)
			);
			expect(reached).toBe(false);
		} finally {
			adb('shell', 'cmd', 'connectivity', 'airplane-mode', 'disable');
			await androidServer.start();
			adb('reverse', port, port);
		}
		await page.reload();
		await expect(addList).toBeVisible();
	});
});

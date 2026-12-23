/**
 * The Svelte shell is complete before it can serve an offline navigation.
 *
 * Also: a tab from a replaced build reloads onto the new build (stale lazy chunks).
 */
import { createHash } from 'node:crypto';
import {
	copyFileSync,
	cpSync,
	existsSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync
} from 'node:fs';
import path from 'node:path';
import type { Page, Route } from '@playwright/test';
import { waitUntil } from './support/app';
import { test as base, expect } from './support/fixtures';
import { CLIENT_ASSETS, ENTRY, FRONTEND, freePort, TestServer } from './support/server';
import type { OpenSession } from './support/sessions';

const WORKER_PREFIX = 'listr-app-shell-';

const WORKER_SCRIPT = '/service-worker.js';

function cacheNames(page: Page): Promise<string[]> {
	return page.evaluate('caches.keys()');
}

async function waitForControlledPage(page: Page, url: string): Promise<Page> {
	await page.goto(url);
	await page.evaluate('navigator.serviceWorker.ready.then(() => true)');
	// Persistent WebKit exits when its last tab closes. Keep the replacement
	// blank until the old tab closes; it must load the app without warming it.
	const replacement = await page.context().newPage();
	await page.close();
	page = replacement;
	await page.goto(url);
	await page.waitForFunction(
		"navigator.serviceWorker.controller?.scriptURL.endsWith('/service-worker.js')"
	);
	return page;
}

/** Switches real Bun deploys on the same origin with the same test database. */
class BuildServer extends TestServer {
	async switchBuild(build: string, failedAsset?: string): Promise<void> {
		// Remove a precache asset from the deploy, but keep it in the worker's list.
		if (failedAsset !== undefined) rmSync(path.join(build, 'client', failedAsset));
		refreshAssetTable(build);
		await this.stop();
		this.entry = path.join(build, 'index.js');
		await this.start();
	}
}

const test = base.extend<{ buildServer: BuildServer }>({
	buildServer: async ({ tmpPath }, use) => {
		symlinkSync(path.join(FRONTEND, 'node_modules'), path.join(tmpPath, 'node_modules'));
		const server = new BuildServer(tmpPath, await freePort());
		try {
			await server.start();
			await use(server);
		} finally {
			await server.stop();
		}
	}
});

function edit(file: string, change: (text: string) => string): void {
	const text = readFileSync(file, 'utf8');
	const changed = change(text);
	if (changed !== text) writeFileSync(file, changed);
}

/** Update the adapter's file table to match an intentionally edited build. */
function refreshAssetTable(build: string): void {
	edit(path.join(build, 'adapter-bun.js'), (table) =>
		table
			.split('\n')
			.map((line) => {
				if (!line.startsWith('["client_asset",')) return line;
				const [kind, url, name, meta] = JSON.parse(line.replace(/,$/, ''));
				const file = path.join(build, 'client', name);
				if (!existsSync(file)) return line;
				// The hash is the ETag: it only has to change with the content.
				const hash = createHash('sha256').update(readFileSync(file)).digest('hex').slice(0, 16);
				const mtime = Math.floor(statSync(file).mtimeMs);
				return `${JSON.stringify([kind, url, name, { ...meta, hash, mtime }])},`;
			})
			.join('\n')
	);
}

/** Rename the one file in `directory` that matches; return the old and new names. */
function renameBuilt(directory: string, pattern: RegExp): [from: string, to: string] {
	const from = readdirSync(directory).find((name) => pattern.test(name));
	if (!from) throw new Error(`No ${pattern} in ${directory}`);
	const to = from.replace(/\.js$/, '-B.js');
	renameSync(path.join(directory, from), path.join(directory, to));
	return [from, to];
}

function scriptsIn(directory: string): string[] {
	return readdirSync(directory, { recursive: true, encoding: 'utf8' })
		.filter((name) => name.endsWith('.js'))
		.map((name) => path.join(directory, name));
}

type Changes = { realistic?: boolean; newVersionFile?: boolean; retainOldEntry?: boolean };

/** Make a disposable second deploy with a new worker and a real lazy chunk URL. */
function changedBuild(
	tmpPath: string,
	version: string,
	{ realistic = false, newVersionFile = false, retainOldEntry = false }: Changes = {}
): { build: string; lazyChunk: string } {
	const original = path.dirname(ENTRY);
	const build = path.join(tmpPath, version);
	cpSync(original, build, { recursive: true });
	const client = path.join(build, 'client');
	const immutable = path.join(client, '_app/immutable');
	const assetTable = path.join(build, 'adapter-bun.js');
	const chunk = renameBuilt(path.join(immutable, 'nodes'), /^5\..*\.js$/);
	const renames = [chunk];
	// A real build also renames the entry file (it names the lazy chunks).
	// Without this, immutable caching would keep serving the old entry file.
	const entry = realistic ? renameBuilt(path.join(immutable, 'entry'), /^app\..*\.js$/) : null;
	if (entry) renames.push(entry);
	if (newVersionFile) {
		// SvelteKit compares this file with the one the page was built with.
		const versionFile = path.join(client, '_app/version.json');
		renames.push([JSON.parse(readFileSync(versionFile, 'utf8')).version, version]);
		writeFileSync(versionFile, JSON.stringify({ version }));
	}
	for (const script of [...scriptsIn(client), assetTable, ...scriptsIn(path.join(build, 'server'))])
		edit(script, (text) => renames.reduce((body, [from, to]) => body.replaceAll(from, to), text));
	if (retainOldEntry) {
		if (!entry) throw new Error('retainOldEntry needs realistic');
		const [from, to] = entry;
		const kept = path.join('client/_app/immutable/entry', from);
		copyFileSync(path.join(original, kept), path.join(build, kept));
		edit(assetTable, (table) => {
			const line = table.split('\n').find((candidate) => candidate.includes(to))!;
			return table.replaceAll(line, `${line}\n${line.replaceAll(to, from)}`);
		});
	}
	const worker = path.join(client, 'service-worker.js');
	const oldWorker = readFileSync(worker, 'utf8');
	expect(oldWorker).toMatch(/version:`[^`]+`/);
	expect(oldWorker).toContain(chunk[1]);
	writeFileSync(worker, oldWorker.replace(/version:`[^`]+`/, `version:\`${version}\``));
	edit(path.join(build, 'server/chunks/internal.js'), (shell) =>
		shell.replaceAll('</head>', `<!-- ${version} --></head>`)
	);
	return { build, lazyChunk: `/_app/immutable/nodes/${chunk[1]}` };
}

async function waitForWaitingWorker(page: Page): Promise<void> {
	await page.evaluate(
		'navigator.serviceWorker.getRegistration().then((registration) => (window.__appRegistration = registration))'
	);
	await page.waitForFunction("window.__appRegistration?.waiting?.state === 'installed'");
}

test(
	'built worker takes over and serves a cold offline deep link',
	{ tag: ['@all-engines', '@own-server', '@core'] },
	async ({ server, openSession }) => {
		const page = await waitForControlledPage(await openSession('service-worker-shell'), server.url);
		await expect(page.getByLabel('Room link or code')).toBeVisible();

		expect(await cacheNames(page)).toEqual([expect.stringMatching(`^${WORKER_PREFIX}`)]);
		const cachedUrls = new Set<string>(
			await page.evaluate(async () => {
				const keys = await caches.keys();
				const cache = await caches.open(keys[0]);
				return (await cache.keys()).map((request) => new URL(request.url).pathname);
			})
		);
		expect(cachedUrls).toContain('/');
		expect(cachedUrls).toContain('/robots.txt');
		const immutable = path.join(CLIENT_ASSETS, '_app/immutable');
		const builtAssets = readdirSync(immutable, { recursive: true, withFileTypes: true })
			.filter((entry) => entry.isFile())
			.map((entry) => `/${path.relative(CLIENT_ASSETS, path.join(entry.parentPath, entry.name))}`);
		expect(builtAssets).not.toEqual([]);
		expect(builtAssets.filter((asset) => !cachedUrls.has(asset))).toEqual([]);
		expect([...cachedUrls].some((url) => url === '/api' || url.startsWith('/api/'))).toBe(false);
		expect(cachedUrls).not.toContain('/sw.js');
		expect(cachedUrls).not.toContain(WORKER_SCRIPT);

		const workerResponse = await page.request.get(server.url + WORKER_SCRIPT);
		expect(workerResponse.status()).toBe(200);
		expect(workerResponse.headers()['content-type']).toContain('javascript');
		expect((await workerResponse.text()).toLowerCase()).not.toContain('<html');

		await server.stop();
		await page.goto(server.url + '/room/offline-shell-check');
		await expect(page.getByText('Connect to load this room.')).toBeVisible();
		expect(
			await page.evaluate(async () => {
				try {
					await fetch('/api/v1/last-room');
					return false;
				} catch {
					return true;
				}
			})
		).toBe(true);
	}
);

test(
	'real build swap waits for a stored room change',
	{ tag: '@core' },
	async ({ buildServer: server, openSession, tmpPath }) => {
		const slug = 'build-swap-room';
		const page = await waitForControlledPage(
			await openSession('service-worker-waiting-change'),
			server.url
		);
		await page.evaluate(async (roomSlug) => {
			const db = await new Promise<IDBDatabase>((resolve, reject) => {
				const request = indexedDB.open('listr-queue', 1);
				request.onupgradeneeded = () => {
					request.result.createObjectStore('queue', { keyPath: 'key' });
				};
				request.onsuccess = () => resolve(request.result);
				request.onerror = () => reject(request.error);
			});
			const tx = db.transaction('queue', 'readwrite');
			tx.objectStore('queue').put({
				key: `room:${roomSlug}`,
				entries: [
					{
						opId: 'waiting-build-swap',
						op: {
							type: 'item.quantity_delta',
							list_uid: 'list-1',
							item_uid: 'item-1',
							delta: 1,
							op_id: 'waiting-build-swap'
						},
						at: new Date().toISOString(),
						format: 1,
						state: 'pending'
					}
				]
			});
			await new Promise<void>((resolve, reject) => {
				tx.oncomplete = () => resolve();
				tx.onerror = () => reject(tx.error);
				tx.onabort = () => reject(tx.error);
			});
			db.close();
		}, slug);
		await page.goto(`${server.url}/room/${slug}`);
		await expect(page.getByText("1 change can't be sent")).toBeVisible();
		await page.evaluate('window.__oldTab = true');

		const cacheA = (await cacheNames(page))[0];
		const { build: buildB } = changedBuild(tmpPath, 'test-waiting-change-B');
		await server.switchBuild(buildB);
		await page.evaluate(
			'navigator.serviceWorker.getRegistration().then((registration) => registration.update())'
		);
		await waitForWaitingWorker(page);
		expect(await page.content()).not.toContain('test-waiting-change-B');
		expect(await page.evaluate('window.__oldTab')).toBe(true);
		expect(await cacheNames(page)).toContain(cacheA);

		await page.getByRole('button', { name: 'Discard all' }).click();
		await expect(page.getByText("can't be sent")).toHaveCount(0);
		await comeBackToTheApp(page);
		await page.waitForFunction('window.__oldTab === undefined');
		await page.waitForFunction(
			"document.documentElement.outerHTML.includes('test-waiting-change-B')"
		);
		expect(await cacheNames(page)).toEqual([`${WORKER_PREFIX}test-waiting-change-B`]);
	}
);

test(
	'waiting version takes over when the app opens offline',
	{ tag: '@all-engines' },
	async ({ buildServer: server, openSession, tmpPath }) => {
		const oldTab = await waitForControlledPage(
			await openSession('service-worker-update'),
			server.url
		);
		const cacheA = (await cacheNames(oldTab))[0];
		const cacheB = `${WORKER_PREFIX}test-update-B`;

		const { build: buildB, lazyChunk: lazyB } = changedBuild(tmpPath, 'test-update-B');
		await server.switchBuild(buildB);
		await oldTab.evaluate(
			'navigator.serviceWorker.getRegistration().then((registration) => registration.update())'
		);
		await waitForWaitingWorker(oldTab);
		// The download alone changes nothing: the open tab keeps version A.
		expect(new Set(await cacheNames(oldTab))).toEqual(new Set([cacheA, cacheB]));
		expect(await oldTab.content()).not.toContain('test-update-B');
		await oldTab.evaluate('window.__oldTab = true');

		// Opening the app switches to B, even offline: B is a complete copy.
		await server.stop();
		const newTab = await oldTab.context().newPage();
		// The start page: a room page would also start API requests, and WebKit
		// reports the ones the switch's reload cancels as page errors.
		await newTab.goto(server.url);
		await newTab.waitForFunction("document.documentElement.outerHTML.includes('test-update-B')");
		await expect(newTab.getByLabel('Room link or code')).toBeVisible();
		expect(
			await newTab.evaluate(
				async (url) => (await fetch(url)).headers.get('content-type')?.includes('javascript'),
				lazyB
			)
		).toBe(true);

		// The old tab had no unsent changes, so it reloaded onto B as well.
		await oldTab.waitForFunction('window.__oldTab === undefined');
		await oldTab.waitForFunction("document.documentElement.outerHTML.includes('test-update-B')");
		await newTab.waitForFunction(
			(expected) =>
				caches.keys().then((names) => JSON.stringify(names) === JSON.stringify(expected)),
			[cacheB],
			{ timeout: 10_000 }
		);
	}
);

/** What a phone does when the app returns from the background. */
async function comeBackToTheApp(page: Page): Promise<void> {
	await page.evaluate("document.dispatchEvent(new Event('visibilitychange'))");
}

test('coming back to the app fetches and then switches version', async ({
	buildServer: server,
	openSession,
	tmpPath
}) => {
	const page = await waitForControlledPage(await openSession('service-worker-return'), server.url);
	const { build: buildB } = changedBuild(tmpPath, 'test-return-B');
	await server.switchBuild(buildB);
	await page.evaluate('window.__oldPage = true');

	// The first return only downloads the new version; the page stays.
	await comeBackToTheApp(page);
	await waitForWaitingWorker(page);
	expect(await page.evaluate('window.__oldPage')).toBe(true);

	// Typed text would be lost by a reload, so the next return keeps the page.
	const field = page.getByLabel('Room link or code');
	await field.fill('half-typed');
	await comeBackToTheApp(page);
	// Kept: the check is that the page does not reload. Nothing visible marks
	// a reload that did not happen, so this window is the only check.
	await page.waitForTimeout(500);
	expect(await page.evaluate('window.__oldPage')).toBe(true);
	expect(await page.evaluate('window.__appRegistration.waiting?.state')).toBe('installed');

	// With the field empty again, the next return switches to the new version.
	await field.fill('');
	await comeBackToTheApp(page);
	await page.waitForFunction('window.__oldPage === undefined');
	await page.waitForFunction("document.documentElement.outerHTML.includes('test-return-B')");
	await expect(page.getByLabel('Room link or code')).toBeVisible();
});

test('update keeps versions while an uncontrolled tab is open', async ({
	buildServer: server,
	openSession,
	tmpPath
}) => {
	const unclaimedPage = await openSession('worker-unclaimed-tab');
	await unclaimedPage.goto(server.url);
	await unclaimedPage.evaluate('navigator.serviceWorker.ready.then(() => true)');
	expect(await unclaimedPage.evaluate('navigator.serviceWorker.controller')).toBeNull();
	const cacheA = (await cacheNames(unclaimedPage))[0];

	const context = unclaimedPage.context();
	const oldControlledPage = await context.newPage();
	await oldControlledPage.goto(server.url);
	await oldControlledPage.waitForFunction(
		"navigator.serviceWorker.controller?.scriptURL.endsWith('/service-worker.js')"
	);
	const { build: buildB } = changedBuild(tmpPath, 'test-unclaimed-B');
	await server.switchBuild(buildB);
	await oldControlledPage.evaluate(
		'navigator.serviceWorker.getRegistration().then((registration) => registration.update())'
	);
	await waitForWaitingWorker(oldControlledPage);
	const cacheB = `${WORKER_PREFIX}test-unclaimed-B`;
	expect(new Set(await cacheNames(unclaimedPage))).toEqual(new Set([cacheA, cacheB]));

	await oldControlledPage.close();
	await unclaimedPage.waitForFunction(
		"navigator.serviceWorker.getRegistration().then((registration) => !registration.installing && !registration.waiting && registration.active?.state === 'activated')",
		undefined,
		{ timeout: 20_000 }
	);
	expect(new Set(await cacheNames(unclaimedPage))).toEqual(new Set([cacheA, cacheB]));

	const newPage = await context.newPage();
	await newPage.goto(server.url);
	await newPage.waitForFunction(
		"navigator.serviceWorker.controller?.scriptURL.endsWith('/service-worker.js')"
	);
	expect(new Set(await cacheNames(newPage))).toEqual(new Set([cacheA, cacheB]));

	await unclaimedPage.close();
	await newPage.goto(server.url);
	expect(await cacheNames(newPage)).toEqual([cacheB]);
	await server.stop();
	await newPage.goto(server.url + '/room/reopened-offline');
	await expect(newPage.getByText('Connect to load this room.')).toBeVisible();
	expect(await cacheNames(newPage)).toEqual([cacheB]);
});

test('interrupted update keeps last complete version usable', async ({
	buildServer: server,
	openSession,
	tmpPath
}) => {
	const page = await waitForControlledPage(
		await openSession('service-worker-interrupted-update'),
		server.url
	);
	const cacheA = (await cacheNames(page))[0];

	const { build: buildB, lazyChunk: assetPath } = changedBuild(tmpPath, 'test-interrupted-B');
	await server.switchBuild(buildB, assetPath);
	const response = await page.request.get(server.url + assetPath);
	expect(response.status()).toBe(404);
	expect(response.headers()['content-type'] ?? '').not.toContain('text/html');
	await page.evaluate(
		'navigator.serviceWorker.getRegistration().then((registration) => registration.update())'
	);

	async function installFailed(): Promise<boolean> {
		const state = await page.evaluate<{ installing?: string; waiting?: string }>(
			'navigator.serviceWorker.getRegistration().then((registration) => ({installing: registration.installing?.state, waiting: registration.waiting?.state}))'
		);
		return !state.installing && !state.waiting;
	}

	await waitUntil(
		page,
		installFailed,
		'the interrupted worker install did not fail cleanly',
		30_000
	);

	expect(await cacheNames(page)).toEqual([cacheA]);
	await server.stop();
	await page.goto(server.url + '/room/last-complete-version');
	await expect(page.getByText('Connect to load this room.')).toBeVisible();
	expect(await cacheNames(page)).toEqual([cacheA]);
});

// Stale lazy chunks after a deploy (docs/offline-viewing.md) ---------------------
/** Start a client-side navigation, as a click on an app link does. */
async function clickNewLink(page: Page, href: string): Promise<void> {
	await page.evaluate((href) => {
		const link = document.createElement('a');
		link.href = href;
		link.id = 'injected-link';
		link.textContent = 'go';
		document.body.append(link);
	}, href);
	await page.locator('#injected-link').click();
}

test('failed link click opens the link on the new build', async ({
	buildServer: server,
	openSession,
	tmpPath
}) => {
	const page = await openSession('stale-chunk', { serviceWorkers: 'block' });
	await page.goto(server.url);
	await expect(page.getByLabel('Room link or code')).toBeVisible();
	expect(await page.content()).not.toContain('test-stale-B');

	const { build: buildB } = changedBuild(tmpPath, 'test-stale-B', {
		realistic: true,
		newVersionFile: true
	});
	await server.switchBuild(buildB);
	await page.evaluate('window.__stillOldPage = true');
	await clickNewLink(page, '/list/stale-chunk');

	// The old chunk 404s; the page reloads, so the marker on `window` is gone
	// and the shell comes from build B.
	await page.waitForFunction('window.__stillOldPage === undefined');
	await page.waitForFunction("document.documentElement.outerHTML.includes('test-stale-B')");
	// The list address page of build B ran: its chunk exists and loaded.
	await expect(page.getByText('Connect to open this saved list')).toBeVisible();
});

test('unchanged build keeps the page', async ({ buildServer: server, openSession }) => {
	// No new version: nothing reloads, so the old behaviour is unchanged.
	const page = await openSession('fresh-chunk', { serviceWorkers: 'block' });
	await page.goto(server.url);
	await page.evaluate('window.__stillOldPage = true');
	await clickNewLink(page, '/list/stale-chunk');
	await expect(page.getByText('Connect to open this saved list')).toBeVisible();
	expect(await page.evaluate('window.__stillOldPage')).toBe(true);
});

/**
 * Serve build B, but answer the first page load with build A's page.
 *
 * Build A's page asks for a lazy chunk that build B no longer has, like a tab
 * that was restored just before a deploy. `_app/version.json` stays the same,
 * so SvelteKit's own version check stays quiet and only our handler can act.
 */
async function staleFirstPage(
	server: BuildServer,
	openSession: OpenSession,
	tmpPath: string
): Promise<[Page, string[]]> {
	const page = await openSession('preload-recovers', { serviceWorkers: 'block' });
	const oldShell = await (await page.request.get(`${server.url}/list/stale-chunk`)).body();
	const { build: buildB } = changedBuild(tmpPath, 'test-stale-B', {
		realistic: true,
		retainOldEntry: true
	});
	await server.switchBuild(buildB);
	const pageLoads: string[] = [];

	async function servePage(route: Route) {
		pageLoads.push(route.request().url());
		if (pageLoads.length === 1) {
			await route.fulfill({
				body: oldShell,
				contentType: 'text/html',
				headers: { 'Cache-Control': 'no-store' }
			});
		} else {
			await route.continue();
		}
	}

	await page.route('**/list/stale-chunk', servePage);
	return [page, pageLoads];
}

test('failed first load reloads once and recovers', async ({
	buildServer: server,
	openSession,
	tmpPath
}) => {
	const [page, pageLoads] = await staleFirstPage(server, openSession, tmpPath);
	await page.goto(`${server.url}/list/stale-chunk`);
	await expect(page.getByText('Connect to open this saved list')).toBeVisible();
	await page.waitForFunction("document.documentElement.outerHTML.includes('test-stale-B')");
	// the load that failed, one reload
	expect(pageLoads.length).toBe(2);
});

test('chunk that stays missing shows the error without a loop', async ({
	buildServer: server,
	openSession
}) => {
	const page = await openSession('preload-loop-guard', { serviceWorkers: 'block' });
	const pageLoads: string[] = [];
	page.on('request', (request) => {
		if (request.isNavigationRequest()) pageLoads.push(request.url());
	});
	await page.route('**/_app/immutable/nodes/5.*.js', (route) =>
		route.fulfill({
			status: 404,
			contentType: 'text/html',
			headers: { 'Cache-Control': 'no-store' },
			body: 'gone'
		})
	);
	await page.goto(`${server.url}/list/stale-chunk`);
	await expect(page.getByRole('heading', { name: 'Something went wrong' })).toBeVisible();
	// Kept: the check is that no further reload starts. Nothing visible marks
	// that, so this window is the only check.
	await page.waitForTimeout(1_000);
	// the load that failed, one reload, no more
	expect(pageLoads.length).toBe(2);
});

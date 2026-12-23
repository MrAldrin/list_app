/**
 * The retired worker is removed before the Svelte worker saves its shell.
 *
 * Phones that opened the old (NiceGUI) app still hold its service worker. The
 * server answers `/sw.js` with a kill switch (src/pwa_routes.py, decision 159).
 * This test plays the old install: a small stand-in server serves the old worker
 * at `/sw.js` and a page that registers it, on the port the real server will use
 * later. Then the real server starts on the same address and the old worker asks
 * for its update.
 */
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import type { Page } from '@playwright/test';
import { expect, test } from './support/fixtures';
import { TestServer } from './support/server';

// The worker the old app served until step 4.3 (src/static/sw.js, unchanged).
const OLD_SERVICE_WORKER = `const CACHE_NAME = 'listr-v1';

self.addEventListener('install', (event) => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
  if (event.request.mode === 'navigate') {
    event.respondWith(
      fetch(event.request).catch(() => caches.match(event.request))
    );
  }
});
`;

// What the old pages ran on.
const OLD_PAGE = `<!doctype html><title>old app</title><p>old app</p>
<script>
  navigator.serviceWorker.register('/sw.js');
</script>
`;

/** Serve the old page and its worker on `port`, as the retired app did. */
async function startOldApp(port: number): Promise<Server> {
	const server = createServer((request, response) => {
		const isWorker = request.url === '/sw.js';
		response.setHeader('Content-Type', isWorker ? 'application/javascript' : 'text/html');
		response.end(isWorker ? OLD_SERVICE_WORKER : OLD_PAGE);
	});
	await once(server.listen(port, '127.0.0.1'), 'listening');
	return server;
}

const REGISTRATION_SCRIPTS =
	'navigator.serviceWorker.getRegistrations().then((registrations) => registrations.flatMap((registration) => [registration.installing, registration.waiting, registration.active] .filter(Boolean).map((worker) => new URL(worker.scriptURL).pathname)))';

/** Registered worker scripts, or null while the page is reloading. */
async function registrationScripts(page: Page): Promise<string[] | null> {
	try {
		return await page.evaluate(REGISTRATION_SCRIPTS);
	} catch {
		return null;
	}
}

async function cacheNames(page: Page): Promise<string[]> {
	return await page.evaluate('caches.keys()');
}

test(
	'the old service worker is removed before the new shell is saved',
	{ tag: '@all-engines' },
	async ({ openSession, tmpPath }) => {
		const server = await TestServer.create(tmpPath);
		const oldApp = await startOldApp(server.port);
		let page = await openSession('old-install', { viewport: { width: 390, height: 844 } });
		try {
			await page.goto(server.url);
			await page.evaluate('navigator.serviceWorker.ready.then(() => true)');
			await page.evaluate("caches.open('listr-v1').then((c) => c.put('/old', new Response('x')))");
			expect(await registrationScripts(page)).toEqual(['/sw.js']);
			expect(await cacheNames(page)).toEqual(['listr-v1']);
		} finally {
			oldApp.closeAllConnections();
			oldApp.close();
			await once(oldApp, 'close');
		}

		await server.start();
		try {
			// The old worker asks for its update. The kill switch removes every
			// cache, unregisters, and reloads the page before the Svelte helper runs.
			await page.evaluate(
				'navigator.serviceWorker.getRegistration().then((registration) => registration.update())'
			);
			await page.waitForFunction(
				`${REGISTRATION_SCRIPTS}.then((scripts) => scripts.includes('/service-worker.js') && !scripts.includes('/sw.js'))`,
				undefined,
				{ timeout: 30_000 }
			);
			await expect(page.getByLabel('Room link or code')).toBeVisible();

			await page.waitForFunction(
				"caches.keys().then((names) => names.some((name) => name.startsWith('listr-app-shell-')))",
				undefined,
				{ timeout: 30_000 }
			);

			expect(await registrationScripts(page)).not.toContain('/sw.js');
			expect(await cacheNames(page)).not.toContain('listr-v1');
			expect((await cacheNames(page)).length).toBe(1);

			// Close the page reloaded by the legacy worker. A fresh page waits for
			// the new worker to activate, then reopens under it without claims.
			const context = page.context();
			// A blank replacement keeps persistent WebKit alive, without warming
			// the app before the old tab closes.
			let replacement = await context.newPage();
			await page.close();
			page = replacement;
			await page.goto(server.url);
			await page.evaluate('navigator.serviceWorker.ready.then(() => true)');
			replacement = await context.newPage();
			await page.close();
			page = replacement;
			await page.goto(server.url);
			await page.waitForFunction(
				"navigator.serviceWorker.controller?.scriptURL.endsWith('/service-worker.js')"
			);
			expect((await cacheNames(page))[0].startsWith('listr-app-shell-')).toBe(true);

			await server.stop();
			await page.goto(server.url + '/room/legacy-worker-offline');
			await expect(page.getByText('Connect to load this room.')).toBeVisible();
			expect(await registrationScripts(page)).not.toContain('/sw.js');
		} finally {
			await server.stop();
		}
	}
);

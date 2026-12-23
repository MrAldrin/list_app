/** Install and health contracts against the real Bun build, without a browser. */
import { cpSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test as base } from './support/fixtures';
import { HttpClient, type HttpResponse } from './support/http';
import { storage } from './support/room-api';
import { CLIENT_ASSETS, ENTRY, FRONTEND, freePort, TestServer } from './support/server';

const PNG_SIGNATURE = Buffer.from('\x89PNG\r\n\x1a\n', 'latin1');

/** `client` sends no headers of its own: no origin and no cookies. */
const test = base.extend<{ client: HttpClient }>({
	client: async ({ server }, use) => use(new HttpClient(server.url))
});

function assertSecurity(response: HttpResponse): void {
	expect(response.headers).toMatchObject({
		'x-content-type-options': 'nosniff',
		'x-frame-options': 'DENY',
		'content-security-policy': "frame-ancestors 'none'"
	});
}

function assertPng(response: HttpResponse): void {
	expect(response.status).toBe(200);
	expect(response.headers['content-type']).toBe('image/png');
	expect(response.body.subarray(0, PNG_SIGNATURE.length)).toEqual(PNG_SIGNATURE);
}

function assertNotFoundWithoutHtml(response: HttpResponse): void {
	expect(response.status).toBe(404);
	expect(response.headers['content-type'] ?? '').not.toContain('text/html');
	assertSecurity(response);
}

/** The app's entry script, whose name has a hash of its content. */
function entryScript(assets: string): string {
	const directory = '_app/immutable/entry';
	const name = readdirSync(path.join(assets, directory)).find((file) => /^app\..*\.js$/.test(file));
	return `${directory}/${name}`;
}

test('manifest aliases are public and only change the start url', async ({ client }) => {
	const headers = {
		'content-type': 'application/manifest+json',
		'cache-control': 'no-cache, no-store, must-revalidate'
	};
	const main = (await client.get('/manifest.webmanifest')).json();
	expect(main).toMatchObject({ id: '/', scope: '/', start_url: '/' });
	for (const alias of ['/manifest.webmanifest', '/manifest.json', '/static/manifest.json']) {
		const response = await client.get(alias);
		expect(response.status).toBe(200);
		expect(response.headers).toMatchObject(headers);
		assertSecurity(response);
		expect(response.json()).toEqual(main);
	}

	for (const slug of ['unknown-room', 'room%22%3F%3E%3C%26%20%23', 'a%2Fb']) {
		for (const suffix of ['json', 'webmanifest']) {
			const address = `/room-manifest/${slug}.${suffix}?admin=true&password=secret`;
			const response = await client.get(address);
			expect(response.status).toBe(200);
			expect(response.headers).toMatchObject(headers);
			expect(response.json()).toEqual({ ...main, start_url: `/room/${slug}` });
		}
	}

	expect(main.icons).not.toEqual([]);
	for (const icon of main.icons) assertPng(await client.get(icon.src));
});

for (const [alias, original] of [
	['/apple-touch-icon.png', '/static/icons/apple-touch-icon.png'],
	['/apple-touch-icon-precomposed.png', '/static/icons/apple-touch-icon.png'],
	['/favicon.ico', '/static/icons/favicon-32.png']
]) {
	test(`icon aliases serve the same png (${alias})`, async ({ client }) => {
		const response = await client.get(alias);
		assertPng(response);
		expect(response.body).toEqual((await client.get(original)).body);
		assertSecurity(response);
	});
}

for (const method of ['GET', 'HEAD']) {
	for (const [old, fresh] of [
		['/app', '/'],
		['/app/', '/'],
		['/app?add', '/?add'],
		[
			'/app/room/test/list/groceries?admin=true&name=a%20b',
			'/room/test/list/groceries?admin=true&name=a%20b'
		],
		['/app/share/token', '/share/token'],
		['/app/create-room/token', '/create-room/token'],
		['/app/manifest.webmanifest', '/manifest.webmanifest'],
		['/app//another-host.invalid/path', '/another-host.invalid/path'],
		['/admin/login?source=old', '/admin?source=old']
	]) {
		test(`old addresses redirect permanently (${method} ${old})`, async ({ client }) => {
			const response = await client.request(method, old);
			expect(response.status).toBe(308);
			expect(response.headers.location).toBe(fresh);
			expect(response.body).toHaveLength(0);
			assertSecurity(response);
		});
	}
}

for (const [address, cache] of [
	['/', 'no-store'],
	['/room/test?admin=true', 'no-store'],
	['/room/test/list/groceries', 'no-store'],
	['/list/groceries', 'no-store'],
	['/create-room/token', 'no-store'],
	['/share/token', 'no-cache'],
	['/admin', 'no-cache']
]) {
	test(`page shell headers (${address})`, async ({ client }) => {
		const response = await client.get(address);
		expect(response.headers['content-type']).toMatch(/^text\/html/);
		const head = await client.head(address);
		expect(head.body).toHaveLength(0);
		for (const answer of [response, head]) {
			expect(answer.status).toBe(200);
			expect(answer.headers['cache-control']).toBe(cache);
			expect(answer.headers['referrer-policy']).toBe('same-origin');
			assertSecurity(answer);
		}
	});
}

test('workers and assets do not answer with the page', async ({ client, server }) => {
	const script = await client.get('/sw.js');
	const scriptHead = await client.head('/sw.js');
	for (const response of [script, scriptHead]) {
		expect(response.status).toBe(200);
		expect(response.headers['content-type']).toBe('application/javascript');
		expect(response.headers['cache-control']).toBe('no-store');
		assertSecurity(response);
	}
	expect(scriptHead.body).toHaveLength(0);
	expect(script.text).toContain('registration.unregister');
	expect(script.text).not.toContain('respondWith');
	expect(script.text.toLowerCase()).not.toContain('<html');
	const refused = await client.post('/sw.js', { headers: { Origin: server.url } });
	expect(refused.headers.allow).toBe('GET, HEAD');
	expect((await client.post('/sw.js')).status).toBe(403);

	for (const [address, cache, media] of [
		['/service-worker.js', 'no-cache', 'javascript'],
		['/robots.txt', 'no-cache', 'text/plain'],
		['/_app/version.json', 'no-cache', 'application/json'],
		[`/${entryScript(CLIENT_ASSETS)}`, 'public, max-age=31536000, immutable', 'javascript']
	]) {
		const response = await client.get(address);
		expect(response.headers['content-type']).toContain(media);
		const head = await client.head(address);
		expect(head.body).toHaveLength(0);
		for (const answer of [response, head]) {
			expect(answer.status).toBe(200);
			expect(answer.headers['cache-control']).toBe(cache);
			assertSecurity(answer);
		}
		const unchanged = await client.get(address, {
			headers: { 'If-None-Match': response.headers.etag }
		});
		expect(unchanged.status).toBe(304);
		assertSecurity(unchanged);
	}

	for (const address of [
		'/_app/immutable/missing.js',
		'/static',
		'/static/sw.js',
		'/room-manifest/missing.txt'
	])
		assertNotFoundWithoutHtml(await client.get(address));
	for (const address of ['/api', '/api/v1/nothing']) {
		const response = await client.get(address);
		expect(response.status).toBe(404);
		expect(response.json().error.code).toBe('not_found');
		assertSecurity(response);
	}
});

test('missing worker is not html', async ({ tmpPath }) => {
	const build = path.join(tmpPath, 'build-ts');
	cpSync(path.dirname(ENTRY), build, { recursive: true });
	symlinkSync(path.join(FRONTEND, 'node_modules'), path.join(tmpPath, 'node_modules'));
	const assets = path.join(build, 'client');
	const missingChunk = entryScript(assets);
	for (const name of ['service-worker.js', missingChunk]) rmSync(path.join(assets, name));
	const server = new TestServer(tmpPath, await freePort(), path.join(build, 'index.js'));
	try {
		await server.start();
		const client = new HttpClient(server.url);
		for (const method of ['GET', 'HEAD']) {
			assertNotFoundWithoutHtml(await client.request(method, '/service-worker.js'));
			assertNotFoundWithoutHtml(await client.request(method, `/${missingChunk}`));
			const legacy = await client.request(method, '/sw.js');
			expect(legacy.status).toBe(200);
			expect(legacy.headers['content-type']).toBe('application/javascript');
			expect(legacy.headers['cache-control']).toBe('no-store');
		}
	} finally {
		await server.stop();
	}
});

test(
	'health checks the database and never returns app html',
	{ tag: '@own-server' },
	async ({ client, server }) => {
		async function check(status: number, ok: boolean): Promise<void> {
			const response = await client.get('/healthz');
			expect(response.status).toBe(status);
			expect(response.json()).toEqual({ ok });
			expect(response.headers['content-type']).toMatch(/^application\/json/);
			expect(response.headers['cache-control']).toBe('no-store');
			assertSecurity(response);
		}

		await check(200, true);
		{
			using db = storage(server);
			db.execute('ALTER TABLE rooms RENAME TO rooms_unavailable');
		}
		await check(503, false);
		expect((await client.head('/healthz')).status).toBe(405);
	}
);

/** Read the page as the server sends it: no script of the app has run. */
function headAttributes(page: Page, selector: string, attribute: string) {
	return page
		.locator(`head ${selector}`)
		.evaluateAll((elements, name) => elements.map((el) => el.getAttribute(name)), attribute);
}

test('built shell declares home screen icon', async ({ client, server, openSession }) => {
	const page = await openSession('shell', { javaScriptEnabled: false });
	const address = `${server.url}/room/home-ab12cd`;
	await page.goto(address);
	const icons = await headAttributes(page, 'link[rel~="apple-touch-icon"]', 'href');
	expect(icons.map((href) => new URL(href!, address).pathname)).toEqual([
		'/static/icons/apple-touch-icon.png'
	]);
	const capable = await headAttributes(page, 'meta[name=apple-mobile-web-app-capable]', 'content');
	expect(capable).toEqual(['yes']);
	assertPng(await client.get('/static/icons/apple-touch-icon.png'));
});

import { expect, it } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import { serverDatabase } from '../test-support/server';

const db = serverDatabase();
async function serve(path: string, method = 'GET', origin = 'https://list.test') {
	const url = new URL(path, 'https://list.test');
	const request = new Request(url, { method, headers: { origin } });
	const { handle } = await import('../../hooks.server');
	return handle({
		event: { request, url, route: { id: null } } as RequestEvent,
		resolve: async () =>
			new Response('page', { headers: { 'content-type': 'text/html', etag: 'old' } })
	});
}
it('keeps room manifests public, URL-encoded and free of query secrets', async () => {
	const manifest = await (await serve('/manifest.webmanifest')).json();
	expect(manifest).toMatchObject({ id: '/', scope: '/', start_url: '/' });
	for (const path of ['/manifest.json', '/static/manifest.json'])
		expect(await (await serve(path)).json()).toEqual(manifest);
	for (const slug of ['missing', 'room%22%3F%3E%3C%26%20%23', 'a%2Fb', "a!'()*"])
		for (const ext of ['webmanifest', 'json']) {
			const response = await serve(`/room-manifest/${slug}.${ext}?admin=true&password=secret`);
			expect(response.status).toBe(200);
			expect(response.headers.get('content-type')).toBe('application/manifest+json');
			expect(response.headers.get('cache-control')).toBe('no-cache, no-store, must-revalidate');
			expect(await response.json()).toEqual({
				...manifest,
				start_url: '/room/' + (slug.startsWith('a!') ? 'a%21%27%28%29%2A' : slug)
			});
		}
	for (const path of [
		'/room-manifest/..\u002ejson',
		'/room-manifest/%.json',
		'/static/sw.js',
		'/_app/missing.js',
		'/service-worker.js/missing'
	])
		expect((await serve(path)).status).toBe(404);
	for (const icon of manifest.icons) {
		const response = await serve(icon.src);
		expect(response.headers.get('content-type')).toBe('image/png');
		expect(
			Buffer.from(await response.arrayBuffer())
				.subarray(0, 8)
				.toString('hex')
		).toBe('89504e470d0a1a0a');
	}
});
it('redirects old paths within the origin and never caches personal pages', async () => {
	for (const method of ['GET', 'HEAD']) {
		for (const [old, next] of [
			['/app', '/'],
			['/app?add', '/?add'],
			['/app//elsewhere.test/path', '/elsewhere.test/path'],
			['/app/room/foo?name=a%20b', '/room/foo?name=a%20b'],
			['/admin/login/', '/admin']
		]) {
			const response = await serve(old, method);
			expect(response.status).toBe(308);
			expect(response.headers.get('location')).toBe(next);
			expect(await response.text()).toBe('');
		}
		for (const path of [
			'/',
			'/room/home',
			'/list/abc',
			'/create-room/token',
			'/share/token',
			'/admin'
		]) {
			const response = await serve(path, method);
			expect(response.headers.get('cache-control')).toBe(
				path.startsWith('/share') || path === '/admin' ? 'no-cache' : 'no-store'
			);
			expect(response.headers.get('referrer-policy')).toBe('same-origin');
			expect(response.headers.has('etag')).toBe(false);
			expect(await response.text()).toBe(method === 'HEAD' ? '' : 'page');
		}
	}
	expect((await serve('/sw.js', 'HEAD')).headers.get('cache-control')).toBe('no-store');
	for (const path of ['/sw.js', '/app', '/healthz'])
		expect((await serve(path, 'POST')).status).toBe(405);
	expect((await serve('/', 'POST', 'https://elsewhere.test')).status).toBe(403);
});
it('checks SQLite health, not the page fallback', async () => {
	expect(await (await serve('/healthz')).json()).toEqual({ ok: true });
	db().exec('DROP TABLE rooms');
	const failed = await serve('/healthz');
	expect(failed.status).toBe(503);
	expect(await failed.json()).toEqual({ ok: false });
});

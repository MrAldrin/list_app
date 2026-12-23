import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// Run the actual worker callbacks with a small synthetic build manifest.
const origin = 'https://list.test';
const shell = origin + '/';
const chunk = origin + '/_app/app.js';
const current = 'listr-app-shell-B';
const old = 'listr-app-shell-A';
const registration = { installing: false, waiting: false };
const clients = { matchAll: vi.fn() };
const skipWaiting = vi.fn();
const callbacks = new Map<string, (event: unknown) => void>();
vi.mock('$app/env', () => ({ version: 'B' }));
vi.mock('$app/paths', () => ({ resolve: () => '/' }));
vi.mock('$app/manifest', () => ({
	immutable: [{ path: '/_app/app.js' }],
	assets: [
		'/robots.txt',
		'/api',
		'/api/v1/rooms',
		'/sw.js',
		'/service-worker.js',
		'https://other.test/a'
	].map((path) => ({ path })),
	prerendered: [{ path: '/' }, { path: '/_app/app.js' }]
}));
vi.mock('$app/service-worker', () => ({
	self: {
		location: { origin },
		registration,
		clients,
		skipWaiting,
		addEventListener: (type: string, callback: (event: unknown) => void) =>
			callbacks.set(type, callback)
	}
}));

const cache = { put: vi.fn(), match: vi.fn() };
const storage = {
	open: vi.fn(async () => cache),
	keys: vi.fn(async () => [old, current, 'other-app']),
	delete: vi.fn()
};
const network = vi.fn(async () => new Response('network'));
beforeEach(async () => {
	vi.clearAllMocks();
	registration.installing = registration.waiting = false;
	clients.matchAll.mockResolvedValue([{ id: 'old-tab' }]);
	cache.match.mockResolvedValue(undefined);
	vi.stubGlobal('caches', storage);
	vi.stubGlobal('fetch', network);
	// Keep the worker in its own WebWorker TypeScript project, not the DOM project.
	const load = import.meta.glob('./service-worker.ts');
	await load['./service-worker.ts']();
});
afterEach(() => vi.unstubAllGlobals());

function dispatch(type: string, fields: Record<string, unknown> = {}) {
	const handle = vi.fn<(result: Promise<Response | void>) => void>();
	callbacks.get(type)!({ waitUntil: handle, respondWith: handle, ...fields });
	return handle.mock.calls[0]?.[0];
}
function request(url: string, mode = 'navigate', method = 'GET') {
	return dispatch('fetch', { request: { url: new URL(url, origin).href, mode, method } });
}

it('stages the shell first, once per asset, without API data, other origins or worker scripts', async () => {
	await dispatch('install');
	expect(storage.open).toHaveBeenCalledWith(current);
	const urls = [shell, chunk, origin + '/robots.txt'];
	expect(network.mock.calls).toEqual(urls.map((url) => [url, { cache: 'reload' }]));
	expect(cache.put.mock.calls.map(([url]) => url)).toEqual(urls);
	expect(storage.delete).not.toHaveBeenCalled();
	expect(skipWaiting).not.toHaveBeenCalled();
	dispatch('message', { data: { type: 'update' } });
	expect(skipWaiting).not.toHaveBeenCalled();
	dispatch('message', { data: { type: 'skip-waiting' } });
	expect(skipWaiting).toHaveBeenCalledOnce();
});

it.each([
	{ url: origin + '/api/v1/private' },
	{ url: 'https://other.test/app.js' },
	{ type: 'opaque' },
	{ ok: false }
])('never activates a partial shell after a failed or redirected chunk: %o', async (fields) => {
	const bad = Object.defineProperties(
		new Response(),
		Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, { value }]))
	);
	network.mockResolvedValueOnce(new Response()).mockResolvedValueOnce(bad);
	await expect(dispatch('install')).rejects.toThrow('Could not precache');
	expect(cache.put).toHaveBeenCalledTimes(1);
	expect(storage.delete.mock.calls).toEqual([[current]]);
});

it('keeps a complete previous version when storage fills during installation', async () => {
	cache.put.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('quota exceeded'));
	await expect(dispatch('install')).rejects.toThrow('quota exceeded');
	expect(storage.delete.mock.calls).toEqual([[current]]);
});

it('does not intercept writes, admin, APIs, foreign pages, or assets outside the exact build', () => {
	for (const path of [
		'/api',
		'/api/v1/rooms',
		'/admin',
		'/admin/rooms',
		'/healthz',
		'/app/room',
		'/manifest.webmanifest',
		'https://other.test/room'
	])
		expect(request(path)).toBeUndefined();
	expect(request('/room/home', 'navigate', 'POST')).toBeUndefined();
	expect(request(chunk + '?bypass', 'cors')).toBeUndefined();
	expect(request('/room/home', 'cors')).toBeUndefined();
	expect(storage.open).not.toHaveBeenCalled();
	expect(network).not.toHaveBeenCalled();
});

it('serves the matching cached shell and chunk and falls back only for the missing request', async () => {
	const page = new Response('offline page'),
		js = new Response('version B');
	cache.match.mockResolvedValueOnce(page).mockResolvedValueOnce(js);
	expect(await request('/room/home')).toBe(page);
	expect(cache.match).toHaveBeenCalledWith(shell);
	expect(await request(chunk, 'cors')).toBe(js);
	expect(cache.match).toHaveBeenCalledWith(expect.objectContaining({ url: chunk }));
	expect(network).not.toHaveBeenCalled();
	expect(storage.keys).toHaveBeenCalledOnce();
	await request('/share/link');
	await request(chunk, 'cors');
	expect(network.mock.calls).toEqual([
		[expect.objectContaining({ url: origin + '/share/link' })],
		[expect.objectContaining({ url: chunk })]
	]);
});

it('delays cleanup during an update or while an unclaimed tab still needs the old build', async () => {
	registration.installing = true;
	await dispatch('activate');
	registration.installing = false;
	registration.waiting = true;
	await request('/');
	registration.waiting = false;
	clients.matchAll.mockResolvedValueOnce([{ id: 'old-tab' }, { id: 'unclaimed' }]);
	await dispatch('activate');
	expect(storage.delete).not.toHaveBeenCalled();
	await request('/room/home');
	expect(storage.delete.mock.calls).toEqual([[old]]);
});

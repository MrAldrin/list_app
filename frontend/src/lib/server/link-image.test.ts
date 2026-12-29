import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { fetchLinkImage, pagePicture, type Network } from './link-image';

const image = Buffer.from('image bytes');
const seen: { url: string; host: string }[] = [];
let server: http.Server;
let port: number;
let network: Network;
const resolve = vi.fn<Network['resolve']>();

beforeAll(async () => {
	server = http.createServer((request, response) => {
		const url = request.url ?? '';
		seen.push({ url, host: request.headers.host ?? '' });
		const html = (body: string) =>
			response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(body);
		if (url === '/image.jpg') response.writeHead(200, { 'content-type': 'image/jpeg' }).end(image);
		else if (url === '/page') html('<meta property="og:image" content="/image.jpg">');
		else if (url === '/empty') html('<p>No picture</p>');
		else if (url === '/page-of-page') html('<meta property="og:image" content="/empty">');
		else if (url === '/private-image')
			html('<meta property="og:image" content="http://10.0.0.1/a.jpg">');
		else if (url === '/long')
			html(`<meta property="og:image" content="/image.jpg">${'x'.repeat(3e6)}`);
		else if (url === '/redirect') response.writeHead(302, { location: '/image.jpg' }).end();
		else if (url === '/to-private')
			response.writeHead(302, { location: 'http://169.254.169.254/latest' }).end();
		else if (url === '/to-file') response.writeHead(302, { location: 'file:///etc/passwd' }).end();
		else if (url === '/loop') response.writeHead(302, { location: '/loop' }).end();
		else if (url === '/pdf')
			response.writeHead(200, { 'content-type': 'application/pdf' }).end('x');
		else if (url === '/huge')
			response.writeHead(200, { 'content-type': 'image/png' }).end(Buffer.alloc(9 * 1024 * 1024));
		else if (url === '/packed')
			response.writeHead(200, { 'content-type': 'image/png', 'content-encoding': 'gzip' }).end('x');
		else if (url === '/untyped') response.writeHead(200).end('x');
		else response.writeHead(404, { 'content-type': 'text/html' }).end();
	});
	await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
	port = (server.address() as AddressInfo).port;
	// Only this test server is reachable; every other address keeps the real answer: refused.
	network = {
		resolve,
		allowed: (url, address) => url.port === String(port) && address === '127.0.0.1'
	};
});
afterAll(() => new Promise((done) => server.close(done)));
beforeEach(() => {
	seen.length = 0;
	resolve.mockReset().mockResolvedValue([{ address: '127.0.0.1', family: 4 }]);
});
const at = (path: string) => `http://shop.test:${port}${path}`;

it.each(['/image.jpg', '/page', '/redirect', '/long'])('finds the picture of %s', async (path) => {
	expect(await fetchLinkImage(at(path), network)).toEqual(image);
	// The checked address was used, and the site still sees its own name.
	expect(seen[0].host).toBe(`shop.test:${port}`);
});

it.each([
	'/empty',
	'/page-of-page',
	'/private-image',
	'/to-private',
	'/to-file',
	'/loop',
	'/pdf',
	'/huge',
	'/packed',
	'/untyped',
	'/missing'
])('gives nothing for %s', async (path) => {
	expect(await fetchLinkImage(at(path), network)).toBeNull();
	expect(seen.length).toBeLessThanOrEqual(5);
});

it('connects to nothing when any address of the site is refused, or none is known', async () => {
	for (const answer of [
		[
			{ address: '127.0.0.1', family: 4 },
			{ address: '10.0.0.1', family: 4 }
		],
		[]
	]) {
		resolve.mockResolvedValue(answer);
		expect(await fetchLinkImage(at('/image.jpg'), network)).toBeNull();
	}
	resolve.mockRejectedValue(Error('unknown host'));
	expect(await fetchLinkImage(at('/image.jpg'), network)).toBeNull();
	expect(
		await fetchLinkImage(at('/image.jpg').replace('//', '//user:secret@'), network)
	).toBeNull();
	expect(seen).toEqual([]);
});

it('refuses this computer, in every spelling, with the settings of the app', async () => {
	for (const host of [
		'127.0.0.1',
		'localhost',
		'[::1]',
		'2130706433',
		'0x7f.1',
		'[::ffff:127.0.0.1]'
	])
		expect(await fetchLinkImage(`http://${host}:${port}/image.jpg`)).toBeNull();
	expect(await fetchLinkImage('http://127.0.0.1/image.jpg')).toBeNull();
	expect(seen).toEqual([]);
});

it('stops waiting for a site that never answers', async () => {
	vi.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort());
	resolve.mockReturnValue(new Promise(() => {}));
	expect(await fetchLinkImage(at('/image.jpg'), network)).toBeNull();
	vi.restoreAllMocks();
});

it.each([
	['<meta property="og:image" content="https://a.test/1.jpg">', 'https://a.test/1.jpg'],
	["<META content='/2.jpg?a=1&amp;b=2' property='og:image'/>", 'https://shop.test/2.jpg?a=1&b=2'],
	['<meta name=twitter:image content=3.jpg>', 'https://shop.test/dir/3.jpg'],
	[
		'<meta name="twitter:image" content="/t.jpg"><meta property="og:image" content="/o.jpg">',
		'https://shop.test/o.jpg'
	],
	[
		'<meta property="og:image" content="/first.jpg"><meta property="og:image" content="/b.jpg">',
		'https://shop.test/first.jpg'
	],
	[
		'<meta property="og:title" content="a > b"><meta property="og:image" content="/&#x34;&#53;.jpg">',
		'https://shop.test/45.jpg'
	],
	['<meta property="og:image" content="/&#x110000;.jpg">', 'https://shop.test/&#x110000;.jpg'],
	['<meta property="og:image" content="">', undefined],
	['<meta property="og:image" content="http://">', undefined],
	['<meta charset="utf-8">', undefined]
])('reads the picture address from %s', (html, expected) => {
	expect(pagePicture(html, new URL('https://shop.test/dir/page'))?.href).toBe(expected);
});

it.each(['<meta ', '<meta "', `<meta ${'a'.repeat(3000)}`, `<meta a${' '.repeat(3000)}`])(
	'reads a hostile page of %j quickly',
	(part) => {
		const start = performance.now();
		pagePicture(part.repeat(1_000_000 / part.length), new URL('https://shop.test'));
		expect(performance.now() - start).toBeLessThan(1000);
	}
);

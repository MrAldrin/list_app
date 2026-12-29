import { lookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { isIP, type LookupFunction } from 'node:net';
import { isPublicAddress } from './public-address';

// Shorter than the 10 seconds after which Bun closes a silent connection.
const TIMEOUT_MS = 8_000;
const MAX_REDIRECTS = 4;
const MAX_PAGE_BYTES = 1024 * 1024;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

type Address = { address: string; family: number };
/** Tests replace these two to use a local server. The app never does. */
export type Network = {
	resolve: (host: string) => Promise<Address[]>;
	allowed: (url: URL, address: string) => boolean;
};
const internet: Network = {
	resolve: (host) => lookup(host, { all: true }),
	allowed: (url, address) => url.port === '' && isPublicAddress(address)
};

/** The checked address to connect to. Throws for anything that is not public. */
async function checkedAddress(url: URL, network: Network): Promise<Address> {
	if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
		throw Error('Unsupported link');
	const host = url.hostname.replace(/^\[|\]$/g, '');
	const family = isIP(host);
	const addresses = family ? [{ address: host, family }] : await network.resolve(host);
	if (!addresses.length || !addresses.every(({ address }) => network.allowed(url, address)))
		throw Error('Link address is not public');
	return addresses.find((address) => address.family === 4) ?? addresses[0];
}

function request(url: URL, address: Address, signal: AbortSignal): Promise<http.IncomingMessage> {
	// Connect to the address that was checked. A second DNS lookup could give another one.
	const pinned: LookupFunction = (_host, options, callback) =>
		options.all ? callback(null, [address]) : callback(null, address.address, address.family);
	return new Promise((resolve, reject) => {
		(url.protocol === 'https:' ? https : http)
			.get(
				url,
				{
					agent: false,
					lookup: pinned,
					signal,
					headers: {
						Accept: 'text/html,image/jpeg,image/png,image/webp,image/gif;q=0.9,*/*;q=0.1',
						'Accept-Encoding': 'identity',
						'User-Agent': 'Mozilla/5.0 (compatible; ListR link preview)'
					}
				},
				resolve
			)
			.on('error', reject);
	});
}

type Answer = { url: URL; type: string; body: Buffer };

/** One GET with redirects. Every step has its address checked again. */
async function get(start: URL, network: Network, signal: AbortSignal): Promise<Answer> {
	let url = start;
	for (let step = 0; step <= MAX_REDIRECTS; step += 1) {
		const address = await checkedAddress(url, network);
		signal.throwIfAborted();
		const response = await request(url, address, signal);
		const { statusCode = 0, headers } = response;
		if (statusCode >= 300 && statusCode < 400 && headers.location) {
			response.destroy();
			url = new URL(headers.location, url);
			continue;
		}
		const type = (headers['content-type'] ?? '').split(';', 1)[0].trim().toLowerCase();
		const isImage = type.startsWith('image/');
		const isPage = type === 'text/html' || type === 'application/xhtml+xml';
		if (statusCode !== 200 || (!isImage && !isPage) || headers['content-encoding']) {
			response.destroy();
			throw Error('The link gave no page or picture');
		}
		const limit = isImage ? MAX_IMAGE_BYTES : MAX_PAGE_BYTES;
		const chunks: Buffer[] = [];
		let size = 0;
		for await (const chunk of response) {
			chunks.push(chunk);
			size += chunk.length;
			if (size <= limit) continue;
			response.destroy();
			// The picture address is near the start of a page; the rest is not needed.
			if (isPage) break;
			throw Error('The picture is too large');
		}
		return { url, type, body: Buffer.concat(chunks) };
	}
	throw Error('Too many redirects');
}

const ENTITIES: Record<string, string> = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>' };
function decodeEntities(text: string): string {
	return text.replace(
		/&(?:#(\d{1,7})|#x([\da-f]{1,6})|(amp|quot|apos|lt|gt));/gi,
		(all, dec, hex, name) => {
			if (name) return ENTITIES[name.toLowerCase()];
			const code = dec ? Number(dec) : parseInt(hex, 16);
			return code <= 0x10ffff ? String.fromCodePoint(code) : all;
		}
	);
}

const MAX_META_TAGS = 500;
const MAX_META_LENGTH = 4000;
const PICTURE_TAGS = ['og:image:secure_url', 'og:image', 'og:image:url', 'twitter:image'];

/** The picture that a page names for previews, as an address; null when there is none. */
export function pagePicture(html: string, page: URL): URL | null {
	const found = new Map<string, string>();
	// The limits keep a hostile page from blocking the server with a very long search.
	for (const text of html.split(/<meta\s/i, MAX_META_TAGS).slice(1)) {
		const tag = /^(?:"[^"]*"|'[^']*'|[^'">])*>/.exec(text.slice(0, MAX_META_LENGTH))?.[0];
		if (!tag) continue;
		const attributes = new Map<string, string>();
		for (const [, name, double, single, bare] of tag.matchAll(
			/([\w:-]{1,30})\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g
		))
			attributes.set(name.toLowerCase(), decodeEntities(double ?? single ?? bare).trim());
		const key = (attributes.get('property') ?? attributes.get('name') ?? '').toLowerCase();
		const content = attributes.get('content');
		if (content && !found.has(key)) found.set(key, content);
	}
	for (const key of PICTURE_TAGS) {
		const address = found.get(key);
		if (address && URL.canParse(address, page.href)) return new URL(address, page);
	}
	return null;
}

async function findImage(link: URL, network: Network, signal: AbortSignal) {
	const first = await get(link, network, signal);
	if (first.type.startsWith('image/')) return first.body;
	const picture = pagePicture(first.body.toString('utf8'), first.url);
	if (!picture) return null;
	const second = await get(picture, network, signal);
	return second.type.startsWith('image/') ? second.body : null;
}

function stopped(signal: AbortSignal): Promise<never> {
	return new Promise((_, reject) => {
		const stop = () => reject(Error('The site was too slow'));
		if (signal.aborted) stop();
		else signal.addEventListener('abort', stop, { once: true });
	});
}

/** The bytes of a link's picture (the link itself, or the one its page names), or null. */
export async function fetchLinkImage(
	link: string,
	network: Network = internet
): Promise<Uint8Array | null> {
	const signal = AbortSignal.timeout(TIMEOUT_MS);
	try {
		// A DNS lookup cannot be stopped, so also stop waiting for it.
		return await Promise.race([findImage(new URL(link), network, signal), stopped(signal)]);
	} catch {
		// Unknown host, blocked address, timeout, refused robot: the app shows a plain link.
		return null;
	}
}

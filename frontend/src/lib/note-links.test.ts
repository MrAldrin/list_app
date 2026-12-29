import { expect, it } from 'vitest';
import { linkSite, noteLinks } from './note-links';

it.each([
	['no links here', []],
	[
		'See https://shop.test/a. Then (http://b.test/x_(y)), ok',
		['https://shop.test/a', 'http://b.test/x_(y)']
	],
	['https://a.test/?q=1&b=2#c\nhttps://a.test/?q=1&b=2#c', ['https://a.test/?q=1&b=2#c']],
	['ftp://a.test javascript:alert(1) www.a.test https://', []],
	['"https://a.test/x" <https://b.test>', ['https://a.test/x', 'https://b.test']]
])('finds the links in %j', (text, links) => expect(noteLinks(text)).toEqual(links));

it('stops at ten links', () => {
	const text = Array.from({ length: 12 }, (_, n) => `https://a.test/${n}`).join(' ');
	expect(noteLinks(text)).toHaveLength(10);
});

it('names a link by its site', () => {
	expect(linkSite('https://www.shop.test/a')).toBe('shop.test');
});

/** Normal-browser storage, role isolation and disposable profile cleanup. */
import { existsSync, statSync } from 'node:fs';
import { expect, test } from './support/fixtures';
import { BrowserSessions } from './support/sessions';

for (const withOrigin of [false, true] as const) {
	test(`browser sessions hydrate storage state without sharing (${withOrigin})`, async ({
		browser,
		server,
		tmpPath
	}) => {
		const sessions = new BrowserSessions(browser, tmpPath);
		try {
			const origin = server.url;
			const state = {
				cookies: [
					{
						name: 'session',
						value: 'saved',
						domain: new URL(origin).hostname,
						path: '/',
						expires: -1,
						httpOnly: false,
						secure: false,
						sameSite: 'Lax' as const
					}
				],
				origins: withOrigin
					? [{ origin: origin, localStorage: [{ name: 'key', value: 'saved' }] }]
					: []
			};
			const member = await sessions.newPage('hydrated', { storageState: state });
			await member.goto(origin + '/robots.txt');
			expect(await member.evaluate('document.cookie')).toBe('session=saved');
			expect(await member.evaluate("localStorage.getItem('key')")).toEqual(
				withOrigin ? 'saved' : null
			);
			const visitor = await sessions.newPage('fresh');
			await visitor.goto(origin + '/robots.txt');
			expect(await visitor.evaluate('document.cookie')).toBe('');
			expect(await visitor.evaluate("localStorage.getItem('key')")).toBeNull();
		} finally {
			await sessions.close();
		}
	});
}

test(
	'browser sessions preserve storage without sharing profiles',
	{ tag: '@all-engines' },
	async ({ browser, server, tmpPath }) => {
		const sessions = new BrowserSessions(browser, tmpPath);
		let profiles: string[] = [];
		try {
			const viewport = { width: 390, height: 844 };
			const member = await sessions.newPage('storage-member', { viewport: viewport });
			expect(member.viewportSize()).toEqual(viewport);
			expect(member.context().pages()).toEqual([member]);
			// A static document avoids app/worker code: this checks the harness's
			// native storage contract, independently of service-worker installation.
			const url = server.url + '/robots.txt';
			await member.goto(url);
			await member.evaluate(async () => {
				localStorage.setItem('member-only', 'saved');
				document.cookie = 'member-only=saved; path=/';
				const cache = await caches.open('repro-cache');
				await cache.put('/meta', new Response('payload'));
			});
			const readCache = async () => {
				const cache = await caches.open('repro-cache');
				return (await cache.match('/meta'))?.text();
			};
			expect(await member.evaluate(readCache)).toBe('payload');
			await member.reload();
			expect(await member.evaluate(readCache)).toBe('payload');
			expect(await member.evaluate("localStorage.getItem('member-only')")).toBe('saved');
			expect(await member.evaluate('document.cookie')).toBe('member-only=saved');

			// The replacement must remain cold until the original document closes.
			const replacement = await member.context().newPage();
			expect(replacement.url()).toBe('about:blank');
			await member.close();
			expect(replacement.context().pages()).toEqual([replacement]);
			await replacement.goto(url);
			expect(await replacement.evaluate(readCache)).toBe('payload');
			expect(await replacement.evaluate("localStorage.getItem('member-only')")).toBe('saved');

			const visitor = await sessions.newPage('storage-visitor', { viewport: viewport });
			expect(visitor.context().pages()).toEqual([visitor]);
			await visitor.goto(url);
			expect(await visitor.evaluate("localStorage.getItem('member-only')")).toBeNull();
			expect(await visitor.evaluate('document.cookie')).toBe('');
			expect(await visitor.evaluate('caches.keys()')).toEqual([]);
			profiles = [...sessions.profiles];
			if (browser.browserType().name() === 'webkit') {
				expect(new Set(profiles).size).toBe(2);
			} else {
				expect(profiles).toEqual([]);
			}
			expect(profiles.every((profile) => statSync(profile).isDirectory())).toBe(true);
		} finally {
			await sessions.close();
		}
		expect(profiles.every((profile) => !existsSync(profile))).toBe(true);
	}
);

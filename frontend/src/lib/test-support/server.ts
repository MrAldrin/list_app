import { randomBytes } from 'node:crypto';
import { hashToken } from '../server/room-cookies';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Temporal as fallback } from '@js-temporal/polyfill';
import type { RequestEvent, RequestHandler } from '@sveltejs/kit';
import { afterAll, afterEach, beforeAll, beforeEach, expect, vi } from 'vitest';

const routes = import.meta.glob<Record<string, RequestHandler>>('/src/routes/api/v1/**/+server.ts');
export const password = 'test-only';
export const room = '/rooms/home';
export const session = `${room}/session`;
export const id = () => crypto.randomUUID();
export const op = (type: string, fields: Record<string, unknown> = {}) => ({
	type,
	op_id: id(),
	...fields
});

// Use Bun's own bcrypt implementation even for the fast fixtures.
function bcrypt(method: string, args: unknown[]) {
	return JSON.parse(
		execFileSync(
			'bun',
			[
				'--no-env-file',
				'-e',
				`console.log(JSON.stringify(await Bun.password.${method}(...JSON.parse(await Bun.stdin.text()))))`
			],
			{ input: JSON.stringify(args), encoding: 'utf8' }
		)
	);
}

export function serverDatabase({ fastRoomHashes = false } = {}) {
	let directory: string;
	let template: string;
	let db: DatabaseSync;
	const needsBase64 = !Uint8Array.fromBase64;
	beforeAll(() => {
		directory = mkdtempSync(join(tmpdir(), 'listr-handler-'));
		template = join(directory, 'template.db');
		execFileSync('bun', ['--no-env-file', 'scripts/test-database.ts', '--browser'], {
			env: { ...process.env, APP_PASSWORD: password, DB_PATH: template }
		});
	});
	beforeEach(() => {
		vi.resetModules();
		const filename = join(directory, `${id()}.db`);
		copyFileSync(template, filename);
		vi.stubEnv('DB_PATH', filename);
		vi.stubEnv('APP_PASSWORD', password);
		vi.stubEnv('MODE', 'typescript-server');
		// Node 24 lacks these two standard APIs that Bun provides.
		if (needsBase64)
			Object.defineProperty(Uint8Array, 'fromBase64', {
				configurable: true,
				value: (value: string) => Uint8Array.from(Buffer.from(value, 'base64'))
			});
		if (!globalThis.Temporal) vi.stubGlobal('Temporal', fallback);
		vi.stubGlobal('Bun', {
			password: {
				verify: async (...args: unknown[]) => bcrypt('verify', args),
				hash: async (value: string, options: { algorithm: string; cost: number }) => {
					// Handler tests for other features need working credentials but not a slow hash.
					// Access tests run the unmodified options and check the stored cost.
					if (fastRoomHashes) expect(options).toEqual({ algorithm: 'bcrypt', cost: 12 });
					return bcrypt('hash', [value, fastRoomHashes ? { ...options, cost: 4 } : options]);
				}
			}
		});
		db = new DatabaseSync(filename);
		db.exec("UPDATE rooms SET slug='home'");
	});
	afterEach(async () => {
		try {
			await (await import('../server/runtime')).runtime.dispose();
		} finally {
			db.close();
			if (needsBase64) Reflect.deleteProperty(Uint8Array, 'fromBase64');
			vi.unstubAllEnvs();
			vi.unstubAllGlobals();
		}
	});
	afterAll(() => rmSync(directory, { recursive: true, force: true }));
	return () => db;
}

// Supply Kit's request boundary, not a second API implementation. Keep a separate
// cookie jar for each caller; actual HTTP serialization is tested against Bun.
export function client(origin = 'https://list.test') {
	const jar = new Map<string, string>();
	const cookies = {
		get: (name: string) => jar.get(name),
		set: (name: string, value: string) => jar.set(name, value),
		delete: (name: string) => jar.delete(name)
	};
	async function request(
		method: string,
		path: string,
		body?: unknown,
		headers: Record<string, string> = {}
	) {
		const url = new URL('/api/v1' + path, origin);
		const request = new Request(url, {
			method,
			headers: { origin, 'content-type': 'application/json', ...headers },
			body: JSON.stringify(body)
		});
		for (const [file, load] of Object.entries(routes)) {
			const route = file.slice('/src/routes'.length, -'/+server.ts'.length);
			const match = new RegExp('^' + route.replace(/\[(\w+)\]/g, '(?<$1>[^/]+)') + '$').exec(
				url.pathname
			);
			if (!match) continue;
			const event = {
				url,
				request,
				cookies,
				params: match.groups ?? {},
				route: { id: route }
			} as unknown as RequestEvent;
			const handler = (await load())[method];
			const { handle } = await import('../../hooks.server');
			return handle({ event, resolve: async (e) => handler(e) });
		}
		throw Error(`No route for ${path}`);
	}
	async function json(method: string, path: string, body?: unknown, status = 200) {
		const response = await request(method, path, body);
		const text = await response.text();
		expect(response.status, `${method} ${path}: ${text}`).toBe(status);
		expect(response.headers.get('cache-control')).toBe('no-store');
		return text ? JSON.parse(text) : null;
	}
	const signIn = () => json('POST', session, { password });
	const submit = (body: unknown, status = 200, scope = room) =>
		json('POST', `${scope}/ops`, body, status);
	const feed = (scope = room, since = 0) => json('GET', `${scope}/changes?since=${since}`);
	return { request, json, signIn, submit, feed, jar };
}

export async function member() {
	const c = client();
	await c.signIn();
	return c;
}
// Non-auth tests start with a fresh valid session. No password process per operation test.
export function grantRoom(db: DatabaseSync, c: ReturnType<typeof client>, slug: string) {
	const token = randomBytes(32).toString('base64url');
	db.prepare(
		'INSERT INTO room_access_tokens(room_id,token_hash,authorization_version) SELECT id,?,authorization_version FROM rooms WHERE slug=?'
	).run(hashToken(token), slug);
	c.jar.set('__Host-listapp-room-' + hashToken(slug), token);
	c.jar.set('__Host-listapp-last-room', slug);
}
export function signedInClient(db: DatabaseSync) {
	const c = client();
	grantRoom(db, c, 'home');
	return c;
}
export async function stockedList(c: ReturnType<typeof client>) {
	const list_uid = id(),
		item_uid = id();
	expect(await c.submit(op('list.create', { name: 'Shop', uid: list_uid }))).toMatchObject({
		status: 'applied',
		result: { created: true, list_uid }
	});
	expect(await c.submit(op('item.add', { name: 'Milk', uid: item_uid, list_uid }))).toMatchObject({
		status: 'applied',
		result: { item_uid }
	});
	return { list_uid, item_uid };
}

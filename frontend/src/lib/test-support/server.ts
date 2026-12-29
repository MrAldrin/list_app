import { randomBytes } from 'node:crypto';
import { hashToken } from '../server/room-cookies';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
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

// Use Bun's own image code too: Node has none. Tests see the real sizes and errors.
class BunImage {
	steps: [string, unknown[]][] = [];
	constructor(
		readonly data: Uint8Array,
		readonly options: unknown
	) {}
	resize(...args: unknown[]) {
		this.steps.push(['resize', args]);
		return this;
	}
	jpeg(...args: unknown[]) {
		this.steps.push(['jpeg', args]);
		return this;
	}
	async buffer(): Promise<Buffer> {
		return bunImage(this.data, this.options, this.steps);
	}
}
function bunImage(data: Uint8Array, options: unknown, steps: unknown): Buffer {
	const code = `
		const input = Buffer.from(await Bun.stdin.arrayBuffer());
		const [options, steps] = JSON.parse(process.argv[1]);
		let image = new Bun.Image(input, options);
		for (const [name, args] of steps) image = image[name](...args);
		process.stdout.write(await image.buffer());`;
	return execFileSync('bun', ['--no-env-file', '-e', code, JSON.stringify([options, steps])], {
		input: data,
		stdio: 'pipe',
		maxBuffer: 32 * 1024 * 1024
	});
}

/** A real JPEG of one color. */
export function testJpeg(width = 40, height = 30): Uint8Array<ArrayBuffer> {
	// A 1-pixel GIF, made larger.
	const pixel = Buffer.from('R0lGODlhAQABAIAAAP8AAP///ywAAAAAAQABAAACAkQBADs=', 'base64');
	return new Uint8Array(
		bunImage(pixel, {}, [
			['resize', [width, height, { fit: 'fill' }]],
			['jpeg', [{ quality: 80 }]]
		])
	);
}
export async function pictureSize(data: Uint8Array): Promise<{ width: number; height: number }> {
	const code = `
		const { width, height } = await new Bun.Image(Buffer.from(await Bun.stdin.arrayBuffer())).metadata();
		console.log(JSON.stringify({ width, height }))`;
	return JSON.parse(
		execFileSync('bun', ['--no-env-file', '-e', code], { input: data, encoding: 'utf8' })
	);
}

export function serverDatabase({ fastRoomHashes = false } = {}) {
	let directory: string;
	let template: string;
	let db: DatabaseSync;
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
		vi.stubGlobal('Bun', {
			Image: BunImage,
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
			body: body instanceof Uint8Array ? new Uint8Array(body) : JSON.stringify(body)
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

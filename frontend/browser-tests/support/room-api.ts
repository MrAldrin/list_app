/**
 * Room, share and feed calls over HTTP, for tests of the real server.
 *
 * The expected wire format is written out here on purpose. Do not import it
 * from the app: a wrong change there must fail these tests.
 */
import { execFileSync } from 'node:child_process';
import { createHash, createHmac, randomBytes, randomUUID, scryptSync } from 'node:crypto';
import { expect } from '@playwright/test';
import { HttpClient, type HttpResponse, type HttpStream } from './http';
import { PASSWORD, type Row, TestDatabase, type TestServer } from './server';

type Json = ReturnType<typeof JSON.parse>;

export const API_VERSION = 4;
export const API_VERSION_HEADER = 'x-api-version';
export const PLAIN_LAST_ROOM_COOKIE = 'listapp-last-room';
export const LAST_ROOM_COOKIE = `__Host-${PLAIN_LAST_ROOM_COOKIE}`;

export function tokenHash(token: string): string {
	return createHash('sha256').update(token).digest('hex');
}

export function plainTokenCookieName(slug: string): string {
	return `listapp-room-${tokenHash(slug)}`;
}

export function issueAdminToken({ now = Date.now() / 1000, password = PASSWORD } = {}): string {
	const payload = `v2.${Math.floor(now) + 1800}.${randomBytes(16).toString('hex')}`;
	const key = scryptSync(password, 'listr-admin-cookie-v2', 32, {
		N: 65536,
		r: 8,
		p: 1,
		maxmem: 128 * 1024 * 1024
	});
	const signature = createHmac('sha256', key).update(`listapp-admin-session\0${payload}`);
	return `${payload}.${signature.digest('hex')}`;
}

/** Open the server's database for changes. Close it with `using`. */
export function storage(server: TestServer): TestDatabase {
	return new TestDatabase(server.database);
}

/** The value of an expression that needs the server's runtime. */
function inBun(script: string, ...values: string[]): string {
	const print = `process.stdout.write(String(${script}))`;
	return execFileSync('bun', ['--no-env-file', '-e', print, ...values], { encoding: 'utf8' });
}

/** A stored password hash as old releases made it, with a low cost for speed. */
export function bcryptHash(password: string): string {
	return inBun(
		"Bun.password.hashSync(process.argv[1], { algorithm: 'bcrypt', cost: 4 })",
		password
	);
}

export function bcryptMatches(password: string, hash: string): boolean {
	return (
		inBun('Bun.password.verifySync(process.argv[1], process.argv[2])', password, hash) === 'true'
	);
}

export async function copyDb(source: TestServer, target: TestServer): Promise<void> {
	using db = storage(source);
	await db.copyTo(target.database);
}

export function clientFor(origin: string, publicOrigin = origin): HttpClient {
	return new HttpClient(origin, { Origin: publicOrigin });
}

export function assertHeaders(response: HttpResponse | HttpStream): void {
	expect(response.headers).toMatchObject({
		[API_VERSION_HEADER]: String(API_VERSION),
		'cache-control': 'no-store',
		'x-content-type-options': 'nosniff',
		'x-frame-options': 'DENY',
		'content-security-policy': "frame-ancestors 'none'"
	});
}

export function assertError(response: HttpResponse, status: number, code: string): void {
	expect(response.status, response.text).toBe(status);
	expect(response.headers['content-type'].split(';')[0]).toBe('application/json');
	assertHeaders(response);
	// Exact keys: an error must not leak anything else.
	expect(response.json()).toEqual({ error: { code, message: expect.stringMatching(/./) } });
}

export function sessionPath(slug: string): string {
	return `/api/v1/rooms/${slug}/session`;
}

export function signIn(client: HttpClient, slug: string, password: string): Promise<HttpResponse> {
	return client.post(sessionPath(slug), { json: { password } });
}

/** Check a sign-in answer and its cookies; return the room token. */
export function assertSignIn(
	response: HttpResponse,
	slug: string,
	{ secure }: { secure: boolean }
): string {
	expect(response.status).toBe(200);
	expect(response.json()).toEqual({ room: { slug, name: 'Home' } });
	assertHeaders(response);
	const { cookies } = response;
	const lastName = secure ? LAST_ROOM_COOKIE : PLAIN_LAST_ROOM_COOKIE;
	const tokenName = (secure ? '__Host-' : '') + plainTokenCookieName(slug);
	expect(Object.keys(cookies).toSorted()).toEqual([tokenName, lastName].toSorted());
	for (const { attributes } of Object.values(cookies)) {
		expect('secure' in attributes).toBe(secure);
		expect(attributes).toHaveProperty('httponly');
		expect(attributes).toMatchObject({ path: '/', 'max-age': '31536000' });
		expect(String(attributes.samesite).toLowerCase()).toBe('lax');
		expect(attributes).not.toHaveProperty('domain');
	}
	expect(cookies[lastName].value).toBe(slug);
	const token = cookies[tokenName].value;
	expect(token).toHaveLength(43);
	expect(response.text).not.toContain(token);
	return token;
}

export function addEnrollment(
	db: TestDatabase,
	roomId: number,
	token: string,
	status: string
): number {
	const [[installationId]] = db.execute(
		`INSERT INTO reminder_installations (secret_hash, timezone, created_at, expires_at)
		VALUES (?, 'UTC', CURRENT_TIMESTAMP, '2099-01-01') RETURNING id`,
		[randomBytes(16).toString('hex')]
	);
	db.execute(
		`INSERT INTO reminder_enrollments (installation_id, room_id, token_hash,
		authorization_version, status, activated_at, expires_at, created_at)
		VALUES (?, ?, ?, 1, ?, CURRENT_TIMESTAMP, '2099-01-01', CURRENT_TIMESTAMP)`,
		[installationId, roomId, tokenHash(token), status]
	);
	return installationId;
}

export function grants(server: TestServer): Row[] {
	return server.query('SELECT status, revision FROM reminder_enrollments ORDER BY installation_id');
}

/** A client that is signed in to the server's room. */
export async function member(server: TestServer): Promise<HttpClient> {
	const [[slug]] = server.query('SELECT slug FROM rooms');
	const client = clientFor(server.url);
	const response = await signIn(client, slug, server.password);
	expect(response.ok, response.text).toBe(true);
	return client;
}

export function op<Fields extends object>(
	type: string,
	fields: Fields = {} as Fields
): Fields & { type: string; op_id: string } {
	return { type, op_id: randomUUID(), ...fields };
}

export async function answer(client: HttpClient, path: string, body: unknown): Promise<Json> {
	const response = await client.post(path, { json: body });
	expect(response.status, response.text).toBe(200);
	return response.json();
}

export async function reused(client: HttpClient, path: string, body: unknown): Promise<void> {
	const response = await client.post(path, { json: body });
	expect(response.status, response.text).toBe(409);
	expect(response.json().error.code).toBe('op_id_reused');
}

export async function feed(
	client: HttpClient,
	room: string,
	since: number | bigint
): Promise<Json> {
	const response = await client.get(`${room}/changes?since=${since}`);
	expect(response.status, response.text).toBe(200);
	expect(response.headers['cache-control']).toBe('no-store');
	return response.json();
}

export async function apply(
	client: HttpClient,
	room: string,
	type: string,
	fields: Record<string, unknown> = {}
): Promise<Json> {
	const result = await answer(client, `${room}/ops`, op(type, fields));
	expect(result).toMatchObject({ status: 'applied' });
	return result;
}

export function createList(client: HttpClient, room: string, name = 'Shop'): Promise<Json> {
	return apply(client, room, 'list.create', { name });
}

export async function addItem(
	client: HttpClient,
	room: string,
	list_uid: string,
	name: string
): Promise<string> {
	return (await apply(client, room, 'item.add', { list_uid, name })).result.item_uid;
}

export function shareLinkPath(room: string, uid: string): string {
	return `${room}/lists/${uid}/share-link`;
}

export async function sharePath(client: HttpClient, room: string, uid: string): Promise<string> {
	const response = await client.get(shareLinkPath(room, uid));
	expect(response.status, response.text).toBe(200);
	assertHeaders(response);
	expect(response.json()).toEqual({ token: expect.any(String) });
	return `/api/v1/share/${response.json().token}`;
}

/** Run `action` for each item, one after the other: the order of writes matters. */
export async function inOrder<Item, Result>(
	items: Iterable<Item>,
	action: (item: Item) => Promise<Result>
): Promise<Result[]> {
	const results: Result[] = [];
	for (const item of items) results.push(await action(item));
	return results;
}

import { expect, it, vi } from 'vitest';
import {
	client,
	member,
	password,
	room,
	serverDatabase,
	session,
	stockedList
} from '../test-support/server';
import { hashToken } from './room-cookies';
import { validateNewRoomPassword } from './room-password';

const db = serverDatabase();
it('binds opaque grants to one room, version and scheme, never to the remembered room', async () => {
	const c = await member();
	const key = '__Host-listapp-room-' + hashToken('home');
	const token = c.jar.get(key)!;
	expect(token).toMatch(/^[\w-]{43}$/);
	expect(
		db().prepare('select token_hash,authorization_version from room_access_tokens').all()
	).toEqual([{ token_hash: hashToken(token), authorization_version: 1 }]);
	expect(await c.json('GET', session)).toEqual({ room: { slug: 'home', name: 'Home' } });
	expect(await c.json('GET', '/last-room')).toEqual({ slug: 'home' });
	db().exec(
		"INSERT INTO rooms(name,slug,password_hash) SELECT 'Other','other',password_hash FROM rooms"
	);
	c.jar.set('__Host-listapp-room-' + hashToken('other'), token);
	await c.json('GET', '/rooms/other/session', undefined, 401);
	const plain = client('http://localhost');
	plain.jar.set(key, token);
	await plain.json('GET', session, undefined, 401);
	db().exec('UPDATE rooms SET authorization_version=2');
	await c.json('GET', session, undefined, 401);
	expect(c.jar.has(key)).toBe(false);
});
it('checks origin before content type and rejects oversized, malformed and extra fields without grants', async () => {
	const c = client();
	for (const [headers, status] of [
		[{ origin: 'https://other.test' }, 403],
		[{ 'sec-fetch-site': 'same-site' }, 403],
		[{ 'content-type': 'text/plain' }, 415],
		[{ 'content-type': 'text/plain', origin: '' }, 403]
	] as const) {
		const response = await c.request('POST', session, { password }, { ...headers });
		expect(response.status).toBe(status);
		expect(response.headers.get('x-api-version')).toBe('4');
		expect(response.headers.get('content-security-policy')).toBe("frame-ancestors 'none'");
	}
	for (const body of [null, [], false, 123, {}, { password, extra: true }, { password: 42 }])
		await c.json('POST', session, body, 422);
	await c.json('POST', session, { password: 'å'.repeat(33000) }, 413);
	await c.json('POST', session, undefined, 400);
	expect(db().prepare('select * from room_access_tokens').all()).toEqual([]);
	expect(
		(
			await c.request(
				'POST',
				session,
				{ password },
				{ 'content-type': 'Application/JSON; charset=UTF-8', 'sec-fetch-site': 'same-origin' }
			)
		).status
	).toBe(200);
});
it('does real bcrypt work for unknown rooms and releases failed database reservations', async () => {
	const c = client();
	const verify = vi.spyOn(Bun.password, 'verify');
	const wrong = await c.json('POST', session, { password: 'no' }, 401);
	expect(await c.json('POST', '/rooms/missing/session', { password }, 401)).toEqual(wrong);
	expect(verify).toHaveBeenCalledTimes(2);
	db().exec(
		"CREATE TRIGGER fail BEFORE INSERT ON room_access_tokens BEGIN SELECT RAISE(ABORT,'unavailable'); END"
	);
	for (let i = 0; i < 11; i++) await c.json('POST', session, { password }, 503);
	expect(c.jar.size).toBe(0);
	db().exec('DROP TRIGGER fail');
	await c.signIn();
	for (let i = 0; i < 9; i++) await c.json('POST', session, { password: 'bad' }, 401);
	const limited = await c.request('POST', session, { password }, { 'x-forwarded-for': '10.1.2.3' });
	expect(limited.status).toBe(429);
	expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
});
it('rechecks authorization after password verification without holding a write lock', async () => {
	const c = client();
	vi.spyOn(Bun.password, 'verify').mockImplementationOnce(async () => {
		db().exec('UPDATE rooms SET authorization_version=authorization_version+1');
		return true;
	});
	await c.json('POST', session, { password }, 401);
	expect(db().prepare('select * from room_access_tokens').all()).toEqual([]);
});
it('discards only the oldest token when the room reaches 200 grants', async () => {
	const c = await member();
	db().exec(
		'WITH RECURSIVE t(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM t WHERE n<199) INSERT INTO room_access_tokens(room_id,token_hash,authorization_version) SELECT 1,n,1 FROM t'
	);
	const other = await member();
	expect(
		db().prepare('SELECT count(*) AS n,min(id) AS oldest FROM room_access_tokens').get()
	).toEqual({ n: 200, oldest: 2 });
	await c.json('GET', session, undefined, 401);
	await other.json('GET', session);
});
it('sign-out failure leaves access intact; success revokes only the presented token', async () => {
	const a = await member(),
		b = await member();
	const stale = new Map(a.jar);
	db().exec(
		"CREATE TRIGGER fail BEFORE UPDATE ON room_access_tokens BEGIN SELECT RAISE(ABORT,'fail'); END"
	);
	await a.json('DELETE', session, undefined, 503);
	expect(a.jar).toEqual(stale);
	await a.json('GET', session);
	db().exec('DROP TRIGGER fail');
	for (let i = 0; i < 2; i++) await a.json('DELETE', session, undefined, 204);
	expect(await a.json('GET', '/last-room')).toEqual({ slug: 'home' });
	for (const [key, value] of stale) a.jar.set(key, value);
	await a.json('GET', session, undefined, 401);
	await b.json('GET', session);
});
it('password changes preserve spaces, retain production bcrypt cost and revoke other devices', async () => {
	const a = await member(),
		b = await member();
	const path = room + '/password',
		change = { current_password: password, new_password: ' next ' };
	await a.json('POST', path, { ...change, current_password: 'wrong' }, 403);
	await a.json('POST', path, { ...change, new_password: '123' }, 422);
	await b.json('GET', session);
	await a.json('POST', path, change);
	expect(db().prepare('SELECT password_hash,authorization_version FROM rooms').get()).toEqual({
		password_hash: expect.stringMatching(/^\$2b\$12\$/),
		authorization_version: 2
	});
	await a.json('GET', session);
	await b.json('GET', session, undefined, 401);
	await b.json('POST', session, { password: 'next' }, 401);
	await b.json('POST', session, { password: ' next ' });
});
it('room deletion rolls back dependent writes on failure and clears only the deleted room cookies', async () => {
	const c = await member();
	await stockedList(c);
	db().exec("CREATE TRIGGER fail BEFORE DELETE ON rooms BEGIN SELECT RAISE(ABORT,'fail'); END");
	const before = await c.feed();
	await c.json('DELETE', room, { password }, 503);
	expect(await c.feed()).toEqual(before);
	db().exec('DROP TRIGGER fail');
	await c.json('DELETE', room, { password }, 204);
	expect(c.jar.size).toBe(0);
	for (const table of [
		'items',
		'rooms',
		'lists',
		'processed_ops',
		'room_access_tokens',
		'deletions'
	])
		expect(
			db()
				.prepare('select * from ' + table)
				.all()
		).toEqual([]);
	expect(db().prepare('pragma foreign_key_check').all()).toEqual([]);
});
it.each(['', ' \u0085  ', 'abc', '😀😀😀', 'é'.repeat(37)])(
	'refuses invalid new room password %s',
	(value) => expect(() => validateNewRoomPassword(value)).toThrow()
);
it.each(['1234', ' abc', '😀'.repeat(18), 'é'.repeat(36)])(
	'counts characters for minimum and bytes for maximum %s',
	(value) => expect(() => validateNewRoomPassword(value)).not.toThrow()
);
it.each([
	['delete', 'DELETE', room, { password }],
	['change', 'POST', room + '/password', { current_password: password, new_password: 'next' }]
])('needs the current password to %s a room, also if it changes meanwhile', async (...args) => {
	const [, method, path, body] = args;
	const c = await member();
	const state = () => db().prepare('SELECT password_hash,authorization_version FROM rooms').all();
	const before = state();
	const wrong = Object.fromEntries(Object.entries(body).map(([key]) => [key, 'wrong']));
	expect((await c.json(method, path, wrong, 403)).error.code).toBe('wrong_password');
	expect(state()).toEqual(before);
	vi.spyOn(Bun.password, 'verify').mockImplementationOnce(async () => {
		db().exec("UPDATE rooms SET password_hash='changed'");
		return true;
	});
	expect((await c.json(method, path, body, 403)).error.code).toBe('wrong_password');
	expect(state()).toEqual([{ password_hash: 'changed', authorization_version: 1 }]);
});
it('accepts 72 password bytes and answers no, without bcrypt, for longer input or a damaged hash', async () => {
	const { Effect } = await import('effect');
	const { verifyRoomPassword } = await import('./room-password');
	const verify = vi.spyOn(Bun.password, 'verify').mockResolvedValue(true);
	const check = (value: string, hash: unknown) =>
		Effect.runPromise(verifyRoomPassword(value, hash));
	const { password_hash } = db().prepare('SELECT password_hash FROM rooms').get()!;
	const hash = String(password_hash);
	expect(await check('é'.repeat(36), hash)).toBe(true);
	expect(await check('', hash)).toBe(true);
	expect(verify.mock.calls.map(([value]) => value)).toEqual(['é'.repeat(36), '\0']);
	verify.mockClear();
	expect(await check('é'.repeat(36) + 'a', hash)).toBe(false);
	for (const bad of [null, '', hash.slice(1), hash + 'a', hash.replace(/^\$2.\$../, '$2b$99')])
		expect(await check('test', bad)).toBe(false);
	expect(verify).not.toHaveBeenCalled();
	const failure = (code: string) => Object.assign(new Error('bcrypt'), { code });
	verify.mockRejectedValueOnce(failure('PASSWORD_INVALID_ENCODING'));
	expect(await check('test', hash)).toBe(false);
	verify.mockRejectedValueOnce(failure('OTHER'));
	await expect(check('test', hash)).rejects.toThrow('bcrypt');
});

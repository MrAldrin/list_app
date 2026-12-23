/** Request tests of the Bun room-access routes, using only disposable databases. */
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from './support/fixtures';
import {
	LAST_ROOM_COOKIE,
	PLAIN_LAST_ROOM_COOKIE,
	addEnrollment,
	assertError,
	assertHeaders,
	assertSignIn,
	clientFor,
	grants,
	plainTokenCookieName,
	sessionPath,
	signIn,
	storage,
	tokenHash,
	bcryptHash,
	bcryptMatches,
	copyDb
} from './support/room-api';
import { TestServer, itemNameKey } from './support/server';
import { HttpClient } from './support/http';

test(
	'legacy cookie and short password work on a bun copy',
	{ tag: '@own-server' },
	async ({ tmpPath }) => {
		// obligation: rule-success.SignInToRoom
		// obligation: rule-failure.SignInToRoom.2
		// obligation: rule-entity-creation.SignInToRoom.1
		// obligation: surface-actor.SignIn
		// obligation: surface-provides.SignIn
		// obligation: entity-fields.Room
		// obligation: entity-fields.RoomSession
		// obligation: surface-exposure.PrivateRoom
		const originalDir = path.join(tmpPath, 'original');
		const bunDir = path.join(tmpPath, 'bun');
		for (const directory of [originalDir, bunDir]) mkdirSync(directory);
		const reference = await TestServer.create(originalDir);
		const bun = await TestServer.create(bunDir);
		// Short, UTF-8, and the outer spaces matter.
		const legacy = ' ø ';
		try {
			await reference.start();
			const slug = reference.roomSlug;
			{
				using db = storage(reference);
				db.execute('UPDATE rooms SET password_hash = ? WHERE slug = ?', [bcryptHash(legacy), slug]);
			}
			const client = clientFor(reference.url);
			const oldToken = assertSignIn(await signIn(client, slug, legacy), slug, { secure: false });
			assertError(await signIn(client, slug, legacy.trim()), 401, 'invalid_password');
			await copyDb(reference, bun);

			await bun.start();
			const bunClient = clientFor(bun.url);
			bunClient.cookies.set(plainTokenCookieName(slug), oldToken);
			const response = await bunClient.get(sessionPath(slug));
			expect(response.status).toBe(200);
			expect(response.json()).toEqual({ room: { slug: slug, name: 'Home' } });
			assertError(await signIn(bunClient, slug, legacy.trim()), 401, 'invalid_password');
			const newToken = assertSignIn(await signIn(bunClient, slug, legacy), slug, { secure: false });
			expect(newToken).not.toEqual(oldToken);
			expect(
				bun.query('SELECT authorization_version FROM room_access_tokens WHERE token_hash = ?', [
					tokenHash(newToken)
				])
			).toEqual([[1]]);
		} finally {
			await bun.stop();
			await reference.stop();
		}
	}
);

test(
	'https cookie names are separate from plain http',
	{ tag: '@own-server' },
	async ({ tmpPath }) => {
		const server = await TestServer.create(tmpPath);
		const publicOrigin = 'https://list.test';
		server.env.LISTR_TS_ORIGIN = publicOrigin;
		try {
			await server.start();
			const slug = server.roomSlug;
			const plain = plainTokenCookieName(slug);
			const client = clientFor(server.url, publicOrigin);
			const token = assertSignIn(await signIn(client, slug, server.password), slug, {
				secure: true
			});
			assertError(
				await client.get(sessionPath(slug), { headers: { Cookie: `${plain}=${token}` } }),
				401,
				'not_authenticated'
			);
			const header = { Cookie: `__Host-${plain}=${token}; ${LAST_ROOM_COOKIE}=${slug}` };
			expect((await client.get(sessionPath(slug), { headers: header })).status).toBe(200);
			expect((await client.get('/api/v1/last-room', { headers: header })).json()).toEqual({
				slug: slug
			});
			const signedOut = await client.delete(sessionPath(slug), { headers: header });
			expect(signedOut.status).toBe(204);
			const cleared = signedOut.cookies[`__Host-${plain}`].attributes;
			expect(cleared).toHaveProperty('secure');
			expect(cleared).toHaveProperty('httponly');
			expect(cleared['max-age']).toBe('0');
		} finally {
			await server.stop();
		}
	}
);

test(
	'room keeps newest 200 tokens and checks their version',
	{ tag: '@own-server' },
	async ({ server }) => {
		const slug = server.roomSlug;
		const [roomId, version] = server.query(
			'SELECT id, authorization_version FROM rooms WHERE slug = ?',
			[slug]
		)[0];
		{
			using db = storage(server);
			for (let index = 0; index < 200; index += 1)
				db.execute(
					'INSERT INTO room_access_tokens (room_id, token_hash, authorization_version) VALUES (?, ?, ?)',
					[roomId, tokenHash(`old-token-${index}`), version]
				);
		}
		const name = plainTokenCookieName(slug);
		const oldest = { Cookie: `${name}=old-token-0` };
		const nextOldest = { Cookie: `${name}=old-token-1` };
		const client = clientFor(server.url);
		expect((await client.get(sessionPath(slug), { headers: oldest })).status).toBe(200);
		expect((await signIn(client, slug, server.password)).status).toBe(200);
		assertError(await client.get(sessionPath(slug), { headers: oldest }), 401, 'not_authenticated');
		expect((await client.get(sessionPath(slug), { headers: nextOldest })).status).toBe(200);
		expect(server.query('SELECT COUNT(*) FROM room_access_tokens')).toEqual([[200]]);
		// A stale version must never grant access even if its token row remains.
		{
			using db = storage(server);
			db.execute('UPDATE rooms SET authorization_version = authorization_version + 1');
		}
		assertError(
			await client.get(sessionPath(slug), { headers: nextOldest }),
			401,
			'not_authenticated'
		);
	}
);

test('write admission and api errors', { tag: '@own-server' }, async ({ server }) => {
	// SignIn.SameOriginWrites: admission runs before credential and body checks.
	const slug = server.roomSlug;
	const path = `/api/v1/rooms/${slug}`;
	const client = clientFor(server.url);
	for (const [method, url] of [
		['POST', sessionPath(slug)],
		['DELETE', sessionPath(slug)],
		['POST', `${path}/password`],
		['DELETE', path]
	]) {
		const response = await client.request(method, url, {
			headers: { Origin: 'https://other.test' },
			form: { password: 'x' }
		});
		assertError(response, 403, 'forbidden_origin');
		assertHeaders(response);
	}
	const bare = new HttpClient(server.url);
	const crossSite: Record<string, string>[] = [
		{},
		{ Origin: server.url, 'Sec-Fetch-Site': 'same-site' }
	];
	for (const headers of crossSite) {
		const response = await bare.post(sessionPath(slug), { headers, json: {} });
		assertError(response, 403, 'forbidden_origin');
	}
	const target = sessionPath(slug);
	assertError(await client.post(target, { form: { password: 'x' } }), 415, 'invalid_request');
	const jsonHeaders = { 'Content-Type': 'application/json; charset=UTF-8' };
	for (const [body, status] of [
		[Buffer.from('['), 400],
		[Buffer.from('[]'), 422],
		[Buffer.alloc(65537, 'x'), 413]
	] as const) {
		const response = await client.post(target, { content: body, headers: jsonHeaders });
		assertError(response, status, 'invalid_request');
	}
	for (const body of [
		{},
		{ password: 3 },
		{ password: 'x'.repeat(1025) },
		{ password: 'x', extra: 1 }
	]) {
		assertError(await client.post(target, { json: body }), 422, 'invalid_request');
	}
	assertError(
		await client.post(target, {
			content: Buffer.from('{"password":"\\ud800"}'),
			headers: jsonHeaders
		}),
		422,
		'invalid_request'
	);
	assertError(await client.delete(path), 400, 'invalid_request');
	const wrongMethod = await client.get(path);
	assertError(wrongMethod, 405, 'invalid_request');
	expect(wrongMethod.headers.allow).toContain('DELETE');
	expect(wrongMethod.headers['content-type'].startsWith('application/json')).toBe(true);
	expect(Number(wrongMethod.headers['content-length'])).toEqual(wrongMethod.body.length);
	const unknown = await client.get('/api/v1/no-such-path');
	assertError(unknown, 404, 'not_found');
	assertHeaders(unknown);
	expect(server.query('SELECT id FROM room_access_tokens')).toEqual([]);
});

test('temporary sign in failure returns both slots', { tag: '@own-server' }, async ({ server }) => {
	// obligation: rule-failure.SignInToRoom.1
	// The approved exception is Bun room-only.
	const slug = server.roomSlug;
	const client = clientFor(server.url);
	const wrong = await signIn(client, slug, 'wrong');
	assertError(wrong, 401, 'invalid_password');
	for (let index = 0; index < 10; index += 1) {
		const unknown = await signIn(client, 'unknown-one', 'wrong');
		expect(unknown.json()).toEqual(wrong.json());
		assertError(unknown, 401, 'invalid_password');
	}
	let refused = await signIn(client, 'unknown-one', 'wrong');
	assertError(refused, 429, 'too_many_attempts');
	expect(Number(refused.headers['retry-after'])).toBeGreaterThanOrEqual(1);
	expect(Number(refused.headers['retry-after'])).toBeLessThanOrEqual(60);
	for (let index = 0; index < 8; index += 1) {
		assertError(await signIn(client, slug, 'wrong'), 401, 'invalid_password');
	}
	for (let index = 0; index < 10; index += 1) {
		assertError(await signIn(client, 'unknown-two', 'wrong'), 401, 'invalid_password');
	}
	// Home is at 9/10; all rooms are at 29/30. A failed insert is temporary.
	{
		using db = storage(server);
		db.execute(
			"CREATE TRIGGER fail_sign_in BEFORE INSERT ON room_access_tokens BEGIN SELECT RAISE(ABORT, 'injected sign-in failure'); END"
		);
	}
	for (let index = 0; index < 2; index += 1) {
		const failed = await signIn(client, slug, server.password);
		assertError(failed, 503, 'unavailable');
		expect(failed.headers).not.toHaveProperty('set-cookie');
	}
	expect(server.query('SELECT id FROM room_access_tokens')).toEqual([]);
	{
		using db = storage(server);
		db.execute('DROP TRIGGER fail_sign_in');
	}
	expect((await signIn(client, slug, server.password)).status).toBe(200);
	assertError(await signIn(client, slug, 'wrong'), 401, 'invalid_password');
	for (const name of [slug, 'another-unknown']) {
		refused = await signIn(client, name, server.password);
		assertError(refused, 429, 'too_many_attempts');
		expect(Number(refused.headers['retry-after'])).toBeGreaterThanOrEqual(1);
		expect(Number(refused.headers['retry-after'])).toBeLessThanOrEqual(60);
	}
});

test(
	'sign out revokes only the presented room token',
	{ tag: '@own-server' },
	async ({ server }) => {
		// obligation: rule-success.SignOutOfRoom
		// obligation: surface-actor.PrivateRoom
		// obligation: surface-provides.PrivateRoom
		const slug = server.roomSlug;
		const roomId = server.query('SELECT id FROM rooms WHERE slug = ?', [slug])[0][0];
		const a = clientFor(server.url);
		const b = clientFor(server.url);
		const tokenA = assertSignIn(await signIn(a, slug, server.password), slug, { secure: false });
		const tokenB = assertSignIn(await signIn(b, slug, server.password), slug, { secure: false });
		const name = plainTokenCookieName(slug);
		const old = { Cookie: `${name}=${tokenA}` };
		{
			using db = storage(server);
			addEnrollment(db, roomId, tokenA, 'active');
			addEnrollment(db, roomId, tokenB, 'active');
			addEnrollment(db, roomId, tokenA, 'opted_out');
			db.execute(
				"CREATE TRIGGER fail_cutoff BEFORE UPDATE ON reminder_enrollments BEGIN SELECT RAISE(ABORT, 'injected enrollment failure'); END"
			);
		}
		const failed = await a.delete(sessionPath(slug));
		assertError(failed, 503, 'unavailable');
		expect(failed.headers).not.toHaveProperty('set-cookie');
		expect((await a.get(sessionPath(slug))).status).toBe(200);
		expect(grants(server)).toEqual([
			['active', 1],
			['active', 1],
			['opted_out', 1]
		]);
		{
			using db = storage(server);
			db.execute('DROP TRIGGER fail_cutoff');
		}
		expect(
			(
				await a.delete(sessionPath('another-room'), {
					headers: { Cookie: `${plainTokenCookieName('another-room')}=${tokenA}` }
				})
			).status
		).toBe(204);
		expect((await a.get(sessionPath(slug))).status).toBe(200);
		for (let index = 0; index < 2; index += 1) {
			const done = await a.delete(sessionPath(slug), { headers: old });
			expect(done.status).toBe(204);
			expect(done.body).toHaveLength(0);
			assertHeaders(done);
			expect(done.cookies[name].attributes['max-age']).toBe('0');
		}
		expect((await a.delete(sessionPath(slug))).status).toBe(204);
		expect(grants(server)).toEqual([
			['revoked', 2],
			['active', 1],
			['opted_out', 1]
		]);
		const revoked = await a.get(sessionPath(slug), { headers: old });
		assertError(revoked, 401, 'not_authenticated');
		expect(revoked.cookies[name].attributes['max-age']).toBe('0');
		expect((await b.get(sessionPath(slug))).status).toBe(200);
		expect((await a.get('/api/v1/last-room')).json()).toEqual({ slug: slug });
		assertError(await a.get(sessionPath(slug)), 401, 'not_authenticated');
		assertError(await a.get(sessionPath('another-room')), 401, 'not_authenticated');
	}
);

test(
	'password change replaces all tokens and cuts active enrollments',
	{ tag: '@own-server' },
	async ({ server }) => {
		// obligation: rule-success.ChangeRoomPassword
		// obligation: rule-failure.ChangeRoomPassword.1
		// obligation: rule-failure.ChangeRoomPassword.2
		// obligation: rule-failure.ChangeRoomPassword.3
		// obligation: rule-entity-creation.ChangeRoomPassword.1
		// obligation: derived.RoomSession.current
		const slug = server.roomSlug;
		const roomId = server.query('SELECT id FROM rooms WHERE slug = ?', [slug])[0][0];
		const path = `/api/v1/rooms/${slug}/password`;
		// Exactly 72 UTF-8 bytes, saved as typed.
		const replacement = ' ' + 'ø'.repeat(35) + ' ';
		const change = { current_password: server.password, new_password: replacement };
		const a = clientFor(server.url);
		const b = clientFor(server.url);
		assertError(await a.post(path, { json: change }), 401, 'not_authenticated');
		const ta = assertSignIn(await signIn(a, slug, server.password), slug, { secure: false });
		const tb = assertSignIn(await signIn(b, slug, server.password), slug, { secure: false });
		{
			using db = storage(server);
			addEnrollment(db, roomId, ta, 'active');
			addEnrollment(db, roomId, tb, 'active');
			addEnrollment(db, roomId, ta, 'opted_out');
		}
		const bad = await a.post(path, { json: { ...change, current_password: 'wrong' } });
		assertError(bad, 403, 'wrong_password');
		expect(bad.json().error.message).toBe('Incorrect current password');
		for (const invalid of ['   ', 'abc', replacement + 'x']) {
			assertError(
				await a.post(path, { json: { ...change, new_password: invalid } }),
				422,
				'invalid_request'
			);
		}
		expect(grants(server)).toEqual([
			['active', 1],
			['active', 1],
			['opted_out', 1]
		]);
		const newToken = assertSignIn(await a.post(path, { json: change }), slug, { secure: false });
		expect(new Set([ta, tb])).not.toContain(newToken);
		expect((await a.get(sessionPath(slug))).status).toBe(200);
		assertError(await b.get(sessionPath(slug)), 401, 'not_authenticated');
		assertError(await signIn(b, slug, server.password), 401, 'invalid_password');
		assertError(await signIn(b, slug, replacement + 'x'), 401, 'invalid_password');
		const [[hashText, version]] = server.query(
			'SELECT password_hash, authorization_version FROM rooms WHERE slug = ?',
			[slug]
		);
		expect(version).toBe(2);
		expect(bcryptMatches(replacement, hashText)).toBe(true);
		expect(
			server.query('SELECT token_hash, authorization_version FROM room_access_tokens')
		).toEqual([[tokenHash(newToken), 2]]);
		expect(grants(server)).toEqual([
			['revoked', 2],
			['revoked', 2],
			['opted_out', 1]
		]);
		expect(server.query('SELECT * FROM processed_ops')).toEqual([]);
		const browser = clientFor(server.url);
		expect((await signIn(browser, slug, replacement)).status).toBe(200);
	}
);

test(
	'room delete cascades or rolls back as one write',
	{ tag: '@own-server' },
	async ({ server }) => {
		// obligation: rule-success.DeleteRoomAsParticipant
		// obligation: rule-failure.DeleteRoomAsParticipant.1
		// obligation: rule-failure.DeleteRoomAsParticipant.2
		const slug = server.roomSlug;
		const path = `/api/v1/rooms/${slug}`;
		const roomId = server.query('SELECT id FROM rooms WHERE slug = ?', [slug])[0][0];
		const body = { password: server.password };
		const a = clientFor(server.url);
		const b = clientFor(server.url);
		assertError(await a.request('DELETE', path, { json: body }), 401, 'not_authenticated');
		const ta = assertSignIn(await signIn(a, slug, server.password), slug, { secure: false });
		expect((await signIn(b, slug, server.password)).status).toBe(200);
		const bad = await a.request('DELETE', path, { json: { password: 'wrong' } });
		assertError(bad, 403, 'wrong_password');
		{
			using db = storage(server);
			db.registerItemNameKey();
			addEnrollment(db, roomId, ta, 'active');
			const listId = db.execute(
				"INSERT INTO lists (name, slug, room_id, uid, share_token) VALUES ('List', 'list-test', ?, ?, 'test-share') RETURNING id",
				[roomId, randomUUID()]
			)[0][0];
			db.execute(
				"INSERT INTO items (name, name_key, done, list_id, uid, added_at) VALUES ('Milk', ?, 0, ?, ?, CURRENT_TIMESTAMP)",
				[itemNameKey('Milk'), listId, randomUUID()]
			);
			db.execute(
				"CREATE TRIGGER fail_delete BEFORE DELETE ON rooms BEGIN SELECT RAISE(ABORT, 'injected delete failure'); END"
			);
		}
		const failed = await a.request('DELETE', path, { json: body });
		assertError(failed, 503, 'unavailable');
		expect(failed.headers).not.toHaveProperty('set-cookie');
		expect((await a.get(sessionPath(slug))).status).toBe(200);
		expect(server.query('SELECT name FROM items')).toEqual([['Milk']]);
		expect(grants(server)).toEqual([['active', 1]]);
		{
			using db = storage(server);
			db.execute('DROP TRIGGER fail_delete');
		}
		const done = await a.request('DELETE', path, { json: body });
		expect(done.status).toBe(204);
		expect(done.body).toHaveLength(0);
		expect(Object.keys(done.cookies).toSorted()).toEqual(
			[PLAIN_LAST_ROOM_COOKIE, plainTokenCookieName(slug)].toSorted()
		);
		expect((await a.get('/api/v1/last-room')).json()).toEqual({ slug: null });
		assertError(await b.get(sessionPath(slug)), 401, 'not_authenticated');
		for (const table of [
			'rooms',
			'lists',
			'items',
			'room_access_tokens',
			'reminder_enrollments',
			'deletions'
		]) {
			expect(server.query(`SELECT * FROM ${table}`), table).toEqual([]);
		}
		expect(server.query('PRAGMA foreign_key_check')).toEqual([]);
	}
);

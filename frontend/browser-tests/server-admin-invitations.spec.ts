/** Bun admin and invitation boundaries on disposable SQLite databases. */
import { randomUUID } from 'node:crypto';
import { expect, test } from './support/fixtures';
import type { HttpClient, HttpResponse, SetCookie } from './support/http';
import {
	PLAIN_LAST_ROOM_COOKIE,
	addEnrollment,
	assertError,
	assertHeaders,
	clientFor,
	grants,
	inOrder,
	issueAdminToken,
	plainTokenCookieName,
	sessionPath,
	signIn,
	storage,
	tokenHash
} from './support/room-api';
import { TestServer, itemNameKey } from './support/server';

const ADMIN = '/api/v1/admin/session';

const ROOMS = '/api/v1/admin/rooms';

const INVITATIONS = '/api/v1/admin/invitations';

const COOKIE = 'listapp-admin';

const SESSION_SECONDS = 30 * 60;

type Invitation = { id: number; status: string };

const WEEK = 7 * 24 * 60 * 60;

function unixTime(): number {
	return Math.floor(Date.now() / 1000);
}

async function adminSignIn(client: HttpClient, password: string): Promise<string> {
	const start = unixTime();
	const response = await client.post(ADMIN, { json: { password } });
	expect(response.status).toBe(200);
	expect(response.json()).toEqual({});
	assertHeaders(response);
	const { name, value, attributes } = response.onlyCookie;
	expect([COOKIE, `__Host-${COOKIE}`]).toContain(name);
	expect('secure' in attributes).toBe(name.startsWith('__Host-'));
	assertCookieScope(attributes, String(SESSION_SECONDS));
	const expires = Number(/^v2\.([0-9]+)\.[0-9a-f]{32}\.[0-9a-f]{64}$/.exec(value)?.[1]);
	expect(expires).toBeGreaterThanOrEqual(start + SESSION_SECONDS);
	expect(expires).toBeLessThanOrEqual(unixTime() + SESSION_SECONDS);
	return value;
}

function assertCookieScope(attributes: SetCookie['attributes'], maxAge: string): void {
	expect(attributes).toHaveProperty('httponly');
	expect(attributes).not.toHaveProperty('domain');
	expect(attributes).toMatchObject({ path: '/', 'max-age': maxAge });
	expect(String(attributes.samesite).toLowerCase()).toBe('lax');
}

async function issue(client: HttpClient): Promise<[id: number, token: string]> {
	const response = await client.post(INVITATIONS, { json: {} });
	expect(response.status, response.text).toBe(200);
	assertHeaders(response);
	expect(response.headers).not.toHaveProperty('set-cookie');
	const issued = response.json();
	expect(Object.keys(issued).toSorted()).toEqual(['invitation', 'token']);
	const [entry, token] = [issued.invitation, issued.token];
	expect(Object.keys(entry).toSorted()).toEqual([
		'created_at',
		'expires_at',
		'id',
		'revoked_at',
		'status'
	]);
	expect(entry.status).toBe('active');
	expect(entry.revoked_at).toBeNull();
	expect(token).toMatch(/^[a-zA-Z0-9_-]{43}$/);
	expect(entry.created_at).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
	expect(Date.parse(entry.expires_at) - Date.parse(entry.created_at)).toBe(WEEK * 1000);
	return [entry.id, token];
}

test('admin cookie expiry and sign out scope', { tag: '@own-server' }, async ({ server }) => {
	// obligation: entity-fields.AdminSession
	// obligation: derived.AdminSession.current
	// obligation: config-default.admin_duration
	// obligation: rule-success.SignInAsAdmin
	// obligation: rule-entity-creation.SignInAsAdmin.1
	// obligation: surface-actor.SignIn
	// obligation: surface-provides.SignIn
	// SignIn.BrowserCookies and AdminTools.SeparateAdminAccess.
	const slug = server.roomSlug;
	// Only the v2 cookie format crosses servers. Build a valid, already expired
	// cookie instead of waiting 30 minutes or modifying a signature by hand.
	const old = issueAdminToken();
	const expired = issueAdminToken({ now: unixTime() - SESSION_SECONDS });
	const rotated = issueAdminToken({ password: 'previous-test-app-password' });

	const a = clientFor(server.url);
	const b = clientFor(server.url);
	const tokenA = await adminSignIn(a, server.password);
	const tokenB = await adminSignIn(b, server.password);
	expect(tokenA).not.toEqual(tokenB);
	for (const path of [ADMIN, ROOMS, INVITATIONS]) {
		const response = await a.get(path);
		expect(response.status).toBe(200);
		expect(response.headers).not.toHaveProperty('set-cookie');
	}
	expect((await a.get(ADMIN, { headers: { Cookie: `${COOKIE}=${old}` } })).status).toBe(200);
	const wrong = await a.post(ADMIN, { json: { password: ` ${server.password} ` } });
	assertError(wrong, 401, 'invalid_password');
	expect(wrong.json().error.message).toBe('Wrong password');
	expect(wrong.headers).not.toHaveProperty('set-cookie');
	expect((await a.get(ADMIN)).status).toBe(200);
	assertError(await a.get(sessionPath(slug)), 401, 'not_authenticated');
	expect((await signIn(a, slug, server.password)).status).toBe(200);
	const done = await a.delete(ADMIN);
	expect(done.status).toBe(204);
	expect(done.body).toHaveLength(0);
	assertHeaders(done);
	expect(done.onlyCookie).toMatchObject({ name: COOKIE, attributes: { 'max-age': '0' } });
	expect((await a.get(sessionPath(slug))).status).toBe(200);
	expect((await b.get(ADMIN)).status).toBe(200);
	assertError(await a.get(ADMIN), 401, 'admin_required');
	expect((await a.delete(ADMIN)).status).toBe(204);

	const tampered = old.slice(0, -1) + (old.at(-1) !== '0' ? '0' : '1');
	const browser = clientFor(server.url);
	for (const badToken of [expired, rotated, tampered, old.replaceAll('v2.', 'v1.')]) {
		const response = await browser.get(ADMIN, { headers: { Cookie: `${COOKIE}=${badToken}` } });
		assertError(response, 401, 'admin_required');
		expect(response.cookies[COOKIE].attributes['max-age']).toBe('0');
	}
	expect((await browser.get(ADMIN)).headers).not.toHaveProperty('set-cookie');
	assertError(
		await browser.get(ADMIN, { headers: { Cookie: `__Host-${COOKIE}=${old}` } }),
		401,
		'admin_required'
	);
});

test(
	'https admin cookie and clear use only https name',
	{ tag: '@own-server' },
	async ({ tmpPath }) => {
		const server = await TestServer.create(tmpPath);
		const origin = 'https://list.test';
		server.env.LISTR_TS_ORIGIN = origin;
		try {
			await server.start();
			const client = clientFor(server.url, origin);
			const token = await adminSignIn(client, server.password);
			assertError(
				await client.get(ADMIN, { headers: { Cookie: `${COOKIE}=${token}` } }),
				401,
				'admin_required'
			);
			const headers = { Cookie: `__Host-${COOKIE}=${token}` };
			expect((await client.get(ADMIN, { headers })).status).toBe(200);
			const { name, attributes } = (await client.delete(ADMIN, { headers })).onlyCookie;
			expect(name).toBe(`__Host-${COOKIE}`);
			expect(attributes).toHaveProperty('secure');
			assertCookieScope(attributes, '0');
		} finally {
			await server.stop();
		}
	}
);

test('admin sign in has a separate shared limit', { tag: '@own-server' }, async ({ server }) => {
	// obligation: rule-failure.SignInAsAdmin.1
	// obligation: rule-failure.SignInAsAdmin.2
	// SignIn.PasswordsAndAttemptLimits: success gives its slot back.
	const a = clientFor(server.url);
	const b = clientFor(server.url);
	for (let i = 0; i < 9; i += 1) {
		const browser = i % 2 === 0 ? a : b;
		const wrong = await browser.post(ADMIN, { json: { password: 'wrong' } });
		assertError(wrong, 401, 'invalid_password');
		expect(wrong.headers).not.toHaveProperty('set-cookie');
	}
	await adminSignIn(a, server.password);
	await adminSignIn(b, server.password);
	assertError(await b.post(ADMIN, { json: { password: 'wrong' } }), 401, 'invalid_password');
	for (const browser of [a, b]) {
		const response = await browser.post(ADMIN, { json: { password: server.password } });
		assertError(response, 429, 'too_many_attempts');
		expect(Number(response.headers['retry-after'])).toBeGreaterThanOrEqual(1);
		expect(Number(response.headers['retry-after'])).toBeLessThanOrEqual(60);
		expect(response.headers).not.toHaveProperty('set-cookie');
	}
	expect((await signIn(b, server.roomSlug, server.password)).status).toBe(200);
});

test('admin checks auth before bodies and targets', { tag: '@own-server' }, async ({ server }) => {
	// obligation: rule-failure.ResetRoomPasswordAsAdmin.1
	// obligation: rule-failure.DeleteRoomAsAdmin.1
	// obligation: rule-failure.IssueRoomInvitation.1
	// obligation: rule-failure.RevokeRoomInvitation.1
	// obligation: rule-failure.ReadInvitationHistory.1
	// obligation: rule-failure.CreateRoomAsAdmin.1
	// obligation: surface-actor.AdminTools
	// obligation: surface-actor.Administration
	// SignIn.SameOriginWrites: the shared admission guard still runs first.
	const client = clientFor(server.url);
	expect((await signIn(client, server.roomSlug, server.password)).status).toBe(200);
	for (const path of [ROOMS, INVITATIONS]) {
		assertError(await client.get(path), 401, 'admin_required');
	}
	const writes = [
		['POST', ROOMS],
		['POST', `${ROOMS}/not-a-room/password`],
		['DELETE', `${ROOMS}/not-a-room`],
		['POST', INVITATIONS],
		['POST', `${INVITATIONS}/not-an-id/revoke`]
	];
	const headers = { 'Content-Type': 'application/json' };
	for (const [method, url] of writes) {
		const denied = await client.request(method, url, { content: Buffer.from('['), headers });
		assertError(denied, 401, 'admin_required');
	}
	for (const [method, url] of [
		...writes,
		['POST', ADMIN],
		['DELETE', ADMIN],
		['POST', '/api/v1/invitations/unknown/rooms']
	]) {
		const denied = await client.request(method, url, {
			content: Buffer.from('['),
			headers: { Origin: 'https://elsewhere.test' }
		});
		assertError(denied, 403, 'forbidden_origin');
		expect(denied.headers).not.toHaveProperty('set-cookie');
	}
	assertError(await client.post(ADMIN, { form: { password: 'wrong' } }), 415, 'invalid_request');
});

test(
	'admin creates sorted room overview without room access',
	{ tag: '@own-server' },
	async ({ server }) => {
		// obligation: rule-success.CreateRoomAsAdmin
		// obligation: rule-failure.CreateRoomAsAdmin.2
		// obligation: rule-failure.CreateRoomAsAdmin.3
		// obligation: rule-entity-creation.CreateRoomAsAdmin.1
		// obligation: config-default.room_name_limit
		// obligation: config-default.initial_password_revision
		const admin = clientFor(server.url);
		await adminSignIn(admin, server.password);
		for (const [name, password, message] of [
			[' \t', 'cabin-pw', 'Room name cannot be empty'],
			['ø'.repeat(101), 'cabin-pw', 'Room name can be at most 100 characters'],
			['Cabin', 'abc', 'Password must be at least 4 characters']
		]) {
			const response = await admin.post(ROOMS, { json: { name: name, password: password } });
			assertError(response, 422, 'invalid_request');
			expect(response.json().error.message).toEqual(message);
		}
		const created = await admin.post(ROOMS, { json: { name: '  cabin  ', password: ' x y ' } });
		expect(created.status).toBe(200);
		expect(created.headers).not.toHaveProperty('set-cookie');
		const room = created.json().room;
		const slug = room.slug;
		expect(slug).toMatch(/^cabin-[0-9a-f]{6}$/);
		expect(room).toEqual({ slug: slug, name: 'cabin' });
		expect((await admin.get(ROOMS)).json()).toEqual({
			rooms: [room, { slug: server.roomSlug, name: 'Home' }]
		});
		expect(server.query('SELECT authorization_version FROM rooms WHERE slug = ?', [slug])).toEqual([
			[1]
		]);
		assertError(await admin.get(sessionPath(slug)), 401, 'not_authenticated');
		assertError(await signIn(admin, slug, 'x y'), 401, 'invalid_password');
		expect((await signIn(admin, slug, ' x y ')).status).toBe(200);
	}
);

test('admin reset and delete reuse room lifecycle', { tag: '@own-server' }, async ({ server }) => {
	// obligation: rule-success.ResetRoomPasswordAsAdmin
	// obligation: rule-failure.ResetRoomPasswordAsAdmin.2
	// obligation: rule-success.DeleteRoomAsAdmin
	// obligation: surface-provides.AdminTools
	const slug = server.roomSlug;
	const room = `${ROOMS}/${slug}`;
	const uri = sessionPath(slug);
	const cookie = plainTokenCookieName(slug);
	const admin = clientFor(server.url);
	const a = clientFor(server.url);
	const b = clientFor(server.url);
	await adminSignIn(admin, server.password);
	const ta = (await signIn(a, slug, server.password)).cookies[cookie].value;
	const tb = (await signIn(b, slug, server.password)).cookies[cookie].value;
	const [[roomId]] = server.query('SELECT id FROM rooms WHERE slug = ?', [slug]);
	{
		using db = storage(server);
		addEnrollment(db, roomId, ta, 'active');
		addEnrollment(db, roomId, tb, 'active');
		addEnrollment(db, roomId, tb, 'opted_out');
		db.registerItemNameKey();
		const [listId] = db.execute(
			"INSERT INTO lists (name, slug, room_id, uid, share_token) VALUES ('List', 'list', ?, ?, 'test-share') RETURNING id",
			[roomId, randomUUID()]
		)[0];
		db.execute(
			"INSERT INTO items (name, name_key, done, list_id, uid, added_at) VALUES ('Milk', ?, 0, ?, ?, CURRENT_TIMESTAMP)",
			[itemNameKey('Milk'), listId, randomUUID()]
		);
	}
	const [invitationId] = await issue(admin);
	assertError(
		await admin.post(`${room}/password`, { json: { new_password: ' ' } }),
		422,
		'invalid_request'
	);
	expect(grants(server)).toEqual([
		['active', 1],
		['active', 1],
		['opted_out', 1]
	]);
	const replacement = ' reset-pw ';
	let done = await admin.post(`${room}/password`, { json: { new_password: replacement } });
	expect(done.status).toBe(200);
	expect(done.json()).toEqual({});
	expect(done.headers).not.toHaveProperty('set-cookie');
	expect(server.query('SELECT authorization_version FROM rooms')).toEqual([[2]]);
	expect(server.query('SELECT id FROM room_access_tokens')).toEqual([]);
	expect(grants(server)).toEqual([
		['revoked', 2],
		['revoked', 2],
		['opted_out', 1]
	]);
	expect(server.query('SELECT timezone FROM reminder_installations')).toEqual([
		['UTC'],
		['UTC'],
		['UTC']
	]);
	expect(server.query('SELECT share_token FROM lists')).toEqual([['test-share']]);
	for (const browser of [admin, a, b]) {
		assertError(await browser.get(uri), 401, 'not_authenticated');
	}
	assertError(await signIn(a, slug, server.password), 401, 'invalid_password');
	expect((await signIn(admin, slug, replacement)).status).toBe(200);
	expect((await signIn(b, slug, replacement)).status).toBe(200);
	done = await admin.delete(room);
	expect(done.status).toBe(204);
	expect(done.body).toHaveLength(0);
	expect(Object.keys(done.cookies).toSorted()).toEqual([PLAIN_LAST_ROOM_COOKIE, cookie].toSorted());
	expect((await admin.get(ADMIN)).status).toBe(200);
	expect((await admin.get('/api/v1/last-room')).json()).toEqual({ slug: null });
	assertError(await b.get(uri), 401, 'not_authenticated');
	assertError(await admin.delete(room), 404, 'room_unavailable');
	assertError(
		await admin.post(`${room}/password`, { json: { new_password: replacement } }),
		404,
		'room_unavailable'
	);
	for (const table of ['rooms', 'lists', 'items', 'room_access_tokens', 'reminder_enrollments']) {
		expect(server.query(`SELECT * FROM ${table}`)).toEqual([]);
	}
	expect(server.query('SELECT id FROM room_invitations')).toEqual([[invitationId]]);
	expect(server.query('PRAGMA foreign_key_check')).toEqual([]);
});

test(
	'invitation history retention and public errors',
	{ tag: '@own-server' },
	async ({ server }) => {
		// obligation: entity-fields.RoomInvitation
		// obligation: entity-optional.RoomInvitation.revoked_at
		// obligation: derived.RoomInvitation.usable
		// obligation: config-default.invitation_duration
		// obligation: config-default.inactive_history
		// obligation: rule-success.IssueRoomInvitation
		// obligation: rule-entity-creation.IssueRoomInvitation.1
		// obligation: rule-success.RevokeRoomInvitation
		// obligation: rule-failure.RevokeRoomInvitation.2
		// obligation: rule-success.ReadInvitationHistory
		// obligation: rule-failure.CreateRoomFromInvitation.1
		// obligation: surface-provides.Administration
		const now = unixTime();
		const admin = clientFor(server.url);
		const visitor = clientFor(server.url);
		await adminSignIn(admin, server.password);
		expect((await admin.get(INVITATIONS)).json()).toEqual({ invitations: [] });
		const [expiredId, expiredToken] = await issue(admin);
		const [revokedId, revokedToken] = await issue(admin);
		{
			using db = storage(server);
			db.execute('UPDATE room_invitations SET expires_at = ? WHERE id = ?', [now, expiredId]);
		}
		expect((await visitor.get(`/api/v1/invitations/${revokedToken}`)).status).toBe(200);
		const revoke = `${INVITATIONS}/${revokedId}/revoke`;
		expect((await admin.post(revoke, { json: {} })).json()).toEqual({});
		assertError(
			await visitor.get(`/api/v1/invitations/${revokedToken}`),
			404,
			'invitation_unavailable'
		);
		const before = server.query('SELECT revoked_at FROM room_invitations WHERE id = ?', [
			revokedId
		]);
		expect((await admin.post(revoke, { json: {} })).json()).toEqual({});
		expect(
			(await admin.post(`${INVITATIONS}/${2n ** 63n - 1n}/revoke`, { json: {} })).json()
		).toEqual({});
		expect(before).toEqual(
			server.query('SELECT revoked_at FROM room_invitations WHERE id = ?', [revokedId])
		);
		for (const badId of ['0', 'nan', String(2n ** 63n)]) {
			assertError(
				await admin.post(`${INVITATIONS}/${badId}/revoke`, { json: {} }),
				422,
				'invalid_request'
			);
		}
		assertError(await admin.post(INVITATIONS, { json: { extra: true } }), 422, 'invalid_request');
		assertError(await admin.post(revoke, { json: { extra: true } }), 422, 'invalid_request');
		const [activeId, activeToken] = await issue(admin);
		expect(server.query('SELECT token_hash FROM room_invitations ORDER BY id')).toEqual(
			[expiredToken, revokedToken, activeToken].map((token) => [tokenHash(token)])
		);
		const listed = await admin.get(INVITATIONS);
		expect(listed.status).toBe(200);
		expect(listed.json().invitations.map((entry: Invitation) => [entry.id, entry.status])).toEqual([
			[activeId, 'active'],
			[revokedId, 'revoked'],
			[expiredId, 'expired']
		]);
		for (const token of [expiredToken, revokedToken, activeToken]) {
			expect(listed.text).not.toContain(token);
			expect(listed.text).not.toContain(tokenHash(token));
		}
		for (const token of [expiredToken, revokedToken, 'no-such-token']) {
			const response = await visitor.get(`/api/v1/invitations/${token}`);
			assertError(response, 404, 'invitation_unavailable');
			expect(response.json()).toEqual({
				error: {
					code: 'invitation_unavailable',
					message: 'This invitation is invalid or no longer active.'
				}
			});
			const submit = await visitor.post(`/api/v1/invitations/${token}/rooms`, {
				json: { name: 'Late', password: 'late-pw' }
			});
			expect(submit.status).toBe(404);
			expect(submit.json()).toEqual(response.json());
		}
		{
			using db = storage(server);
			db.execute('UPDATE room_invitations SET expires_at = ? WHERE id = ?', [now, revokedId]);
		}
		expect((await admin.get(INVITATIONS)).json().invitations[1].status).toBe('revoked');
		{
			using db = storage(server);
			db.execute('UPDATE room_invitations SET expires_at = ? WHERE id = ?', [
				now - WEEK,
				revokedId
			]);
			db.execute('UPDATE room_invitations SET expires_at = ?, revoked_at = ? WHERE id = ?', [
				now + WEEK,
				now - WEEK,
				expiredId
			]);
		}
		const kept = (await admin.get(INVITATIONS)).json().invitations;
		expect(kept.map((entry: Invitation) => entry.id)).toEqual([activeId]);
		{
			using db = storage(server);
			db.execute('UPDATE room_invitations SET expires_at = ? WHERE id = ?', [now - WEEK, activeId]);
		}
		const [, freshToken] = await issue(admin);
		expect(server.query('SELECT token_hash FROM room_invitations')).toEqual([
			[tokenHash(freshToken)]
		]);
		assertError(
			await visitor.get(`/api/v1/invitations/${activeToken}`),
			404,
			'invitation_unavailable'
		);
		expect(server.query('SELECT name FROM rooms')).toEqual([['Home']]);
	}
);

test(
	'invitation creation is atomic and stops at five',
	{ tag: '@own-server' },
	async ({ server }) => {
		// obligation: config-default.room_limit
		// obligation: rule-success.CreateRoomFromInvitation
		// obligation: rule-failure.CreateRoomFromInvitation.2
		// obligation: rule-failure.CreateRoomFromInvitation.3
		// obligation: rule-entity-creation.CreateRoomFromInvitation.1
		// obligation: surface-actor.InvitationVisitor
		// obligation: surface-provides.InvitationVisitor
		const admin = clientFor(server.url);
		const visitor = clientFor(server.url);
		await adminSignIn(admin, server.password);
		const [invitationId, token] = await issue(admin);
		const path = `/api/v1/invitations/${token}`;
		for (let index = 0; index < 2; index += 1) {
			const check = await visitor.get(path);
			expect(check.status).toBe(200);
			expect(check.json()).toEqual({});
			expect(check.headers).not.toHaveProperty('set-cookie');
		}
		const body = { name: '  Secret  ', password: 'secret-pw' };
		for (const invalid of [
			{ ...body, name: 'ø'.repeat(101) },
			{ ...body, password: 'abc' }
		]) {
			assertError(await visitor.post(`${path}/rooms`, { json: invalid }), 422, 'invalid_request');
		}
		{
			using db = storage(server);
			db.execute(
				"CREATE TRIGGER fail_room_create BEFORE INSERT ON rooms BEGIN SELECT RAISE(ABORT, 'injected room failure'); END"
			);
		}
		const failure = await visitor.post(`${path}/rooms`, { json: body });
		assertError(failure, 503, 'unavailable');
		expect(server.query('SELECT rooms_created FROM room_invitations')).toEqual([[0]]);
		{
			using db = storage(server);
			db.execute('DROP TRIGGER fail_room_create');
		}

		function submit(browser: HttpClient): Promise<HttpResponse> {
			return browser.post(`${path}/rooms`, { json: body });
		}

		const first = await inOrder([1, 2, 3, 4], () => submit(visitor));
		// Two visitors take the last use at the same time: one wins.
		const final = (await Promise.all([1, 2].map(() => submit(clientFor(server.url))))).toSorted(
			(a, b) => a.status - b.status
		);
		const [last, refused] = final;
		assertError(refused, 404, 'invitation_unavailable');
		const slugs = new Set<string>();
		for (const ok of [...first, last]) {
			expect(ok.status, ok.text).toBe(200);
			expect(ok.headers).not.toHaveProperty('set-cookie');
			const room = ok.json().room;
			expect(Object.keys(room).toSorted()).toEqual(['name', 'slug']);
			expect(room.name).toBe('Secret');
			expect(room.slug).toMatch(/^[a-zA-Z0-9_-]{24}$/);
			slugs.add(room.slug);
		}
		expect(slugs.size).toBe(5);
		expect(server.query('SELECT DISTINCT authorization_version FROM rooms')).toEqual([[1]]);
		expect(server.query('SELECT rooms_created FROM room_invitations')).toEqual([[5]]);
		expect(server.query('SELECT COUNT(*) FROM rooms')).toEqual([[6]]);
		expect(server.query('SELECT * FROM room_access_tokens')).toEqual([]);
		const slug = first[0].json().room.slug;
		assertError(await visitor.get(sessionPath(slug)), 401, 'not_authenticated');
		assertError(await visitor.get(sessionPath(server.roomSlug)), 401, 'not_authenticated');
		expect((await signIn(visitor, slug, 'secret-pw')).status).toBe(200);
		expect((await admin.delete(`${ROOMS}/${last.json().room.slug}`)).status).toBe(204);
		const unavailable = await visitor.get(path);
		assertError(unavailable, 404, 'invitation_unavailable');
		expect(unavailable.json()).toEqual(refused.json());
		let [history] = (await admin.get(INVITATIONS)).json().invitations;
		expect(history.status).toBe('inactive');
		expect(history.id).toEqual(invitationId);
		expect(
			(await admin.post(`${INVITATIONS}/${invitationId}/revoke`, { json: {} })).json()
		).toEqual({});
		[history] = (await admin.get(INVITATIONS)).json().invitations;
		expect(history.status).toBe('revoked');
		expect((await visitor.get(sessionPath(slug))).status).toBe(200);
		expect(server.query('SELECT rooms_created FROM room_invitations')).toEqual([[5]]);
	}
);

/** Private reminder obligations over Bun HTTP on disposable SQLite data. */
import { randomUUID } from 'node:crypto';
import { expect, test } from './support/fixtures';
import type { HttpClient, HttpResponse, SetCookie } from './support/http';
import {
	apply,
	assertError,
	assertSignIn,
	clientFor,
	feed,
	member,
	plainTokenCookieName,
	signIn,
	storage,
	tokenHash
} from './support/room-api';
import { TestServer, type Row } from './support/server';

type Json = ReturnType<typeof JSON.parse>;

const COOKIE = 'listapp-device';

function privatePath(server: TestServer): string {
	return `/api/v1/rooms/${server.roomSlug}/reminders`;
}

function write<Fields extends object>(fields: Fields): Fields & { op_id: string } {
	return { op_id: randomUUID(), ...fields };
}

function ok(response: HttpResponse): Json {
	expect(response.status, response.text).toBe(200);
	expect(response.headers['cache-control']).toBe('no-store');
	return response.json();
}

async function enroll(
	client: HttpClient,
	path: string,
	fields: Record<string, unknown> = {}
): Promise<Json> {
	const response = await client.post(`${path}/enrollment`, { json: write(fields) });
	return ok(response).enrollment;
}

function assertDeviceCookie({ attributes }: SetCookie, secure: boolean): void {
	expect('secure' in attributes).toBe(secure);
	expect(attributes).toHaveProperty('httponly');
	expect(attributes).not.toHaveProperty('domain');
	expect(attributes).toMatchObject({ path: '/', 'max-age': '31536000' });
	expect(String(attributes.samesite).toLowerCase()).toBe('lax');
}

function privateRows(server: TestServer): Row[][] {
	return [
		server.query('SELECT * FROM reminder_installations ORDER BY id'),
		server.query('SELECT * FROM reminder_enrollments ORDER BY installation_id, room_id'),
		server.query('SELECT * FROM reminder_policies ORDER BY id'),
		server.query('SELECT * FROM reminder_policy_rules ORDER BY policy_id, position'),
		server.query('SELECT * FROM reminder_processed_ops ORDER BY id')
	];
}

test('private cookie and explicit resume', { tag: '@own-server' }, async ({ server }) => {
	// PrivateAccess, ExplicitEnrollment, DeviceSettings and RevisionsAndReplay.
	const path = privatePath(server);
	const session = `/api/v1/rooms/${server.roomSlug}/session`;
	const client = await member(server);
	const stranger = clientFor(server.url);
	assertError(await stranger.get(`${path}/preferences`), 401, 'not_authenticated');
	expect(ok(await client.get(`${path}/preferences/device`))).toEqual({ device: null });
	expect(ok(await client.get(`${path}/preferences`))).toEqual({
		enrollment: { state: 'not_enrolled', revision: null }
	});
	expect(client.cookies.has(COOKIE)).toBe(false);
	assertError(await client.get(`${path}/policy`), 403, 'not_enrolled');
	assertError(
		await client.patch(`${path}/preferences/device`, {
			json: write({ base_revision: 1, paused: true })
		}),
		403,
		'not_enrolled'
	);
	const body = write({ timezone: 'Europe/Oslo', mode: 'scheduled' });
	const first = await client.post(`${path}/enrollment`, { json: body });
	const firstView = ok(first).enrollment;
	expect(firstView.state).toBe('active');
	expect(firstView.revision).toBe(1);
	const cookie = first.onlyCookie;
	expect(cookie.name).toBe(COOKIE);
	assertDeviceCookie(cookie, false);
	expect(cookie.value.length).toBe(43);
	expect(first.text).not.toContain(cookie.value);
	expect(server.query('SELECT secret_hash FROM reminder_installations')).toEqual([
		[tokenHash(cookie.value)]
	]);
	let before = privateRows(server);
	let replay = await client.post(`${path}/enrollment`, { json: body });
	expect(ok(replay)).toEqual(first.json());
	expect(replay.cookies).toEqual({});
	expect(privateRows(server)).toEqual(before);
	assertError(
		await client.patch(`${path}/preferences`, { json: { op_id: body.op_id, base_revision: 1 } }),
		409,
		'op_id_reused'
	);

	// The installation namespace is separate from its room enrollment.
	const devicePatch = {
		op_id: body.op_id,
		base_revision: 1,
		quiet_hours: null,
		timezone: 'America/New_York'
	};
	const changed = ok(
		await client.patch(`${path}/preferences/device`, { json: devicePatch })
	).device;
	expect(changed.quiet_hours).toBeNull();
	expect(changed.revision).toBe(2);
	expect(changed.timezone).toBe('America/New_York');
	before = privateRows(server);
	replay = await client.post(`${path}/enrollment`, { json: body });
	expect(ok(replay).enrollment).toEqual(firstView);
	expect(replay.cookies).toEqual({});
	expect(privateRows(server)).toEqual(before);
	assertError(
		await client.post(`${path}/enrollment`, { json: write({ timezone: body.timezone }) }),
		422,
		'invalid_request'
	);
	expect(privateRows(server)).toEqual(before);
	assertError(
		await client.patch(`${path}/preferences/device`, {
			json: write({ base_revision: 1, paused: true })
		}),
		409,
		'revision_conflict'
	);
	assertError(
		await client.patch(`${path}/preferences/device`, {
			json: write({ base_revision: 2, timezone: 'Unknown/Zone' })
		}),
		422,
		'invalid_request'
	);
	expect(ok(await client.get(`${path}/preferences/device`)).device).toEqual(changed);
	expect((await client.delete(session)).status).toBe(204);
	assertError(await client.post(`${path}/enrollment`, { json: body }), 401, 'not_authenticated');
	expect((await signIn(client, server.roomSlug, server.password)).status).toBe(200);
	before = privateRows(server);
	replay = await client.post(`${path}/enrollment`, { json: body });
	expect(ok(replay).enrollment).toEqual({ ...firstView, state: 'needs_resume' });
	expect(replay.cookies).toEqual({});
	expect(privateRows(server)).toEqual(before);
	const revoked = ok(await client.get(`${path}/preferences`)).enrollment;
	expect(revoked.revision).toBe(2);
	const optOut = ok(
		await client.patch(`${path}/preferences`, {
			json: write({ base_revision: 2, opted_out: true })
		})
	).enrollment;
	expect(optOut.state).toBe('opted_out');
	expect(ok(await client.get(`${path}/policy`)).effective.preset).toBe('scheduled');
	const resumed = await enroll(client, path, { base_revision: optOut.revision });
	expect(resumed.state).toBe('active');
	expect(resumed.revision).toBe(4);
	expect(ok(await client.get(`${path}/preferences/device`)).device).toEqual(changed);

	{
		using db = storage(server);
		db.execute("UPDATE reminder_enrollments SET expires_at = '2001-01-01T00:00:00Z'");
	}
	before = privateRows(server);
	expect(ok(await client.get(`${path}/preferences`)).enrollment.state).toBe('needs_resume');
	expect(privateRows(server)).toEqual(before);
	{
		using db = storage(server);
		db.execute("UPDATE reminder_installations SET expires_at = '2001-01-01T00:00:00Z'");
	}
	expect(ok(await client.get(`${path}/preferences/device`))).toEqual({ device: null });
	assertError(
		await client.patch(`${path}/preferences/device`, { json: devicePatch }),
		403,
		'not_enrolled'
	);
	const fresh = await client.post(`${path}/enrollment`, { json: body });
	expect(ok(fresh).enrollment.revision).toBe(1);
	expect(fresh.cookies[COOKIE].value).not.toEqual(cookie.value);
});

test('https cookie ignores plain device secret', { tag: '@own-server' }, async ({ tmpPath }) => {
	const server = await TestServer.create(tmpPath);
	const origin = 'https://list.test';
	server.env.LISTR_TS_ORIGIN = origin;
	try {
		await server.start();
		const slug = server.roomSlug;
		const path = privatePath(server);
		const client = clientFor(server.url, origin);
		const token = assertSignIn(await signIn(client, slug, server.password), slug, { secure: true });
		const roomCookie = `__Host-${plainTokenCookieName(slug)}=${token}`;
		const body = write({ timezone: 'UTC' });
		const response = await client.post(`${path}/enrollment`, {
			json: body,
			headers: { Cookie: roomCookie }
		});
		ok(response);
		const cookie = response.onlyCookie;
		expect(cookie.name).toBe('__Host-listapp-device');
		assertDeviceCookie(cookie, true);
		expect(response.text).not.toContain(cookie.value);
		for (const name of [COOKIE, cookie.name]) {
			const found = ok(
				await client.get(`${path}/preferences/device`, {
					headers: { Cookie: `${roomCookie}; ${name}=${cookie.value}` }
				})
			).device;
			expect(found !== null).toBe(name === cookie.name);
		}
	} finally {
		await server.stop();
	}
});

test(
	'existing private rows replay only within scope',
	{ tag: '@own-server' },
	async ({ server }) => {
		// Synthetic rows in the existing SQLite layout; no second server or oracle.
		const path = privatePath(server);
		const room = path.replace(/\/reminders$/, '');
		const firstSecret = 'synthetic-existing-device';
		// Reusing the ID of a shared change is safe in the private namespace.
		const client = await member(server);
		const other = await member(server);
		const sharedId = randomUUID();
		const firstList = (await apply(client, room, 'list.create', { name: 'First', op_id: sharedId }))
			.result.list_uid;
		const secondList = (await apply(client, room, 'list.create', { name: 'Second' })).result
			.list_uid;
		const old = '2001-01-01T00:00:00Z';
		const future = '2099-01-01T00:00:00Z';
		const body = { op_id: sharedId, base_revision: 0, state: 'off' };
		const savedPolicy = {
			scope: 'list',
			state: 'off',
			preset: null,
			summary_enabled: false,
			rules: [],
			revision: 1,
			activated_at: '2001-01-01T00:00:00.000Z'
		};
		const savedResponse = { policy: savedPolicy, effective: savedPolicy };
		{
			using db = storage(server);
			const [[roomId]] = db.execute('SELECT id FROM rooms');
			const [[roomToken, version]] = db.execute(
				'SELECT token_hash, authorization_version FROM room_access_tokens ORDER BY id LIMIT 1'
			);
			const [[deviceId]] = db.execute(
				"INSERT INTO reminder_installations (secret_hash, timezone, created_at, expires_at, anchor_activated_at, timezone_activated_at) VALUES (?, 'America/New_York', ?, ?, ?, ?) RETURNING id",
				[tokenHash(firstSecret), old, future, old, old]
			);
			db.execute(
				"INSERT INTO reminder_enrollments (installation_id, room_id, token_hash, authorization_version, status, activated_at, expires_at, created_at, policy_activated_at, summary_activated_at) VALUES (?, ?, ?, ?, 'active', ?, ?, ?, ?, ?)",
				[deviceId, roomId, roomToken, version, old, future, old, old, old]
			);
			const [[listId]] = db.execute('SELECT id FROM lists WHERE uid = ?', [firstList]);
			db.execute(
				"INSERT INTO reminder_policies (installation_id, room_id, scope, list_id, state, summary_enabled, revision, activated_at) VALUES (?, ?, 'list', ?, 'off', 0, 1, ?)",
				[deviceId, roomId, listId, savedPolicy.activated_at]
			);
			const canonical = JSON.stringify({
				// The server hashes the keys in alphabetical order.
				action: 'replace_policy',
				base_revision: body.base_revision,
				op_id: body.op_id,
				preset: null,
				rules: [],
				state: body.state,
				summary_enabled: false,
				summary_time: null
			});
			const digest = tokenHash(canonical);
			db.execute(
				"INSERT INTO reminder_processed_ops (scope, installation_id, room_id, op_id, request_hash, response_json, created_at) VALUES ('enrollment', ?, ?, ?, ?, ?, ?)",
				[
					deviceId,
					roomId,
					body.op_id,
					tokenHash(`list:${listId}:${digest}`),
					JSON.stringify(savedResponse),
					old
				]
			);
			db.execute(
				"INSERT INTO rooms (name, slug, password_hash) SELECT 'Other', 'other', password_hash FROM rooms WHERE id = ?",
				[roomId]
			);
		}
		const [[internalId]] = server.query('SELECT id FROM lists WHERE uid = ?', [firstList]);
		const target = `${path}/lists/${firstList}/policy`;
		client.cookies.set(COOKIE, firstSecret);
		let before = privateRows(server);
		expect(ok(await client.get(`${path}/preferences/device`)).device.timezone).toBe(
			'America/New_York'
		);
		expect(ok(await client.get(`${path}/preferences`)).enrollment.state).toBe('active');
		expect(ok(await client.put(target, { json: body }))).toEqual(savedResponse);
		expect(ok(await client.put(`${path}/lists/${internalId}/policy`, { json: body }))).toEqual(
			savedResponse
		);
		assertError(
			await client.put(`${path}/lists/${secondList}/policy`, { json: body }),
			409,
			'op_id_reused'
		);
		assertError(await other.put(target, { json: body }), 403, 'not_enrolled');
		other.cookies.set(COOKIE, 'forged');
		assertError(await other.put(target, { json: body }), 403, 'not_enrolled');
		expect((await signIn(client, 'other', server.password)).status).toBe(200);
		const otherPath = '/api/v1/rooms/other/reminders';
		assertError(
			await client.put(`${otherPath}/lists/${firstList}/policy`, { json: body }),
			403,
			'not_enrolled'
		);
		expect(privateRows(server)).toEqual(before);
		await enroll(client, otherPath);
		before = privateRows(server);
		assertError(
			await client.put(`${otherPath}/lists/${firstList}/policy`, { json: body }),
			404,
			'not_found'
		);
		expect(privateRows(server)).toEqual(before);
	}
);

/** The last Sunday of a month with 31 days, as YYYY-MM-DD. */
function lastSunday(year: number, month: number): string {
	const end = Temporal.PlainDate.from({ year, month, day: 31 });
	return end.subtract({ days: end.dayOfWeek % 7 }).toString();
}

function dayBefore(date: string): string {
	return Temporal.PlainDate.from(date).subtract({ days: 1 }).toString();
}

test('inheritance dst preview and no shared change', { tag: '@own-server' }, async ({ server }) => {
	// PrivatePolicy, ReadOnlyPreview, plus shared due fields and feed projection.
	const path = privatePath(server);
	const room = path.replace(/\/reminders$/, '');
	const year = new Date().getUTCFullYear() + 1;
	const gap = lastSunday(year, 3);
	const fold = lastSunday(year, 10);
	const client = await member(server);
	const listUid = (await apply(client, room, 'list.create', { name: 'Groceries' })).result.list_uid;
	const added = await apply(client, room, 'item.add', { list_uid: listUid, name: 'Milk' });
	const itemUid = added.result.item_uid;
	await apply(client, room, 'item.edit', {
		list_uid: listUid,
		item_uid: itemUid,
		name: 'Milk',
		description: '',
		base_seq: added.seq,
		date: gap,
		due_time: '02:30',
		due_timezone: 'Europe/Oslo'
	});
	const sharedBefore = await feed(client, room, 0);
	const [sharedItem] = sharedBefore.items;
	expect(sharedItem.due_at).toBe(`${gap}T01:00:00.000Z`);
	expect(Object.keys(sharedItem).filter((key) => key.startsWith('reminder_'))).toEqual([]);
	await enroll(client, path, { timezone: 'Europe/Oslo', mode: 'scheduled' });
	const item = `${path}/items/${itemUid}/policy`;
	const listPolicy = `${path}/lists/${listUid}/policy`;
	const preview = `${path}/preview`;
	const target = { item_uid: itemUid };
	expect(ok(await client.get(item)).effective.scope).toBe('room');
	expect(
		ok(await client.post(preview, { json: target })).entries.map((e: Json) => e.instant)
	).toEqual([`${dayBefore(gap)}T01:30:00.000Z`, `${gap}T01:00:00.000Z`]);
	expect(
		ok(await client.put(listPolicy, { json: write({ base_revision: 0, state: 'off' }) })).policy
			.revision
	).toBe(1);
	expect(ok(await client.post(preview, { json: target })).disabled_reasons).toEqual(['policy_off']);
	const fixed = {
		kind: 'fixed',
		date: fold,
		time: '02:30',
		timezone: 'Europe/Oslo'
	};
	const custom = { state: 'replace', preset: 'custom', rules: [fixed] };
	const before = privateRows(server);
	const draft = ok(await client.post(preview, { json: { ...target, draft: custom } }));
	const [provisional] = draft.provisional_fixed_ids;
	expect(draft.entries).toEqual([
		{
			kind: 'rules',
			keys: [`fixed:${provisional}`],
			instant: `${fold}T00:30:00.000Z`,
			deferred_until: `${fold}T07:00:00.000Z`,
			local_day: null
		}
	]);
	expect(privateRows(server)).toEqual(before);
	assertError(
		await client.post(preview, {
			json: {
				...target,
				draft: { ...custom, rules: [{ ...fixed, timezone: 'Unknown/Zone' }] }
			}
		}),
		422,
		'invalid_request'
	);
	const put = ok(await client.put(item, { json: write({ base_revision: 0, ...custom }) }));
	const [stored] = put.policy.rules;
	expect(stored.id).not.toEqual(provisional);
	expect(ok(await client.put(item, { json: write({ base_revision: 1, ...custom }) }))).toEqual(put);
	expect(
		ok(await client.post(preview, { json: { ...target, draft: { state: 'inherit' } } })).source
	).toBe('list');
	const reset = ok(await client.put(item, { json: write({ base_revision: 1, state: 'inherit' }) }));
	expect(reset.policy.activated_at).toBeTruthy();
	expect(reset.policy.revision).toBe(2);
	expect(reset.effective.scope).toBe('list');
	expect(reset.effective.state).toBe('off');
	expect(
		ok(await client.put(listPolicy, { json: write({ base_revision: 1, state: 'inherit' }) }))
			.effective.scope
	).toBe('room');
	const roomPolicy = `${path}/policy`;
	const summary = write({
		base_revision: 0,
		state: 'replace',
		preset: 'daily_summary',
		summary_time: '07:30'
	});
	expect(ok(await client.put(roomPolicy, { json: summary })).policy.revision).toBe(1);
	expect(ok(await client.get(`${path}/preferences`)).enrollment.summary_time).toBe('07:30');
	const forecast = ok(await client.post(preview, { json: target }));
	expect(forecast.entries.length).toBe(5);
	expect(forecast.entries[0]).toEqual({
		kind: 'summary',
		keys: [],
		instant: `${dayBefore(gap)}T06:30:00.000Z`,
		deferred_until: `${dayBefore(gap)}T07:00:00.000Z`,
		local_day: dayBefore(gap)
	});
	ok(
		await client.patch(`${path}/preferences/device`, {
			json: write({ base_revision: 1, paused: true })
		})
	);
	const paused = ok(await client.post(preview, { json: target }));
	expect(paused.disabled_reasons).toEqual(['device_paused']);
	expect(paused.entries).toEqual([]);
	expect(await feed(client, room, 0)).toEqual(sharedBefore);
});

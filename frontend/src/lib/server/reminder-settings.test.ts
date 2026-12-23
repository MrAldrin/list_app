import { afterEach, expect, it, vi } from 'vitest';
import {
	grantRoom,
	id,
	op,
	room,
	serverDatabase,
	signedInClient,
	stockedList
} from '../test-support/server';

const db = serverDatabase();
const base = `${room}/reminders`;
const enroll = `${base}/enrollment`;
const prefs = `${base}/preferences`;
const device = `${prefs}/device`;
const policy = `${base}/policy`;
const preview = `${base}/preview`;
const write = (fields: Record<string, unknown>) => ({ op_id: id(), ...fields });
const timezone = 'Europe/Oslo';
const start = '2026-01-01T10:00:00Z';
const next = '2026-01-02T10:00:00.000Z';
const later = '2026-01-03T10:00:00.000Z';

// Test a calendar boundary without waiting or changing the SQLite clock.
function clock() {
	const now = vi.spyOn(Temporal.Now, 'instant');
	const set = (at: string) => now.mockReturnValue(Temporal.Instant.from(at));
	set(start);
	return set;
}
afterEach(() => vi.restoreAllMocks());

async function enrolled() {
	const c = signedInClient(db());
	await c.json('POST', enroll, write({ timezone }));
	return c;
}

it('lets a device maintain 20 rooms but rejects another without saving a grant', async () => {
	const c = await enrolled();
	const add = db().prepare(
		"INSERT INTO rooms(name,slug,password_hash) SELECT ?,?,password_hash FROM rooms WHERE slug='home'"
	);
	for (let n = 2; n <= 21; n++) {
		const slug = `room-${n}`;
		add.run(slug, slug);
		grantRoom(db(), c, slug);
		const path = `/rooms/${slug}/reminders`;
		const result = await c.json('POST', path + '/enrollment', write({}), n === 21 ? 422 : 200);
		if (n === 21) {
			expect(result.error.message).toContain('too many rooms');
			expect((await c.json('GET', path + '/preferences')).enrollment.state).toBe('not_enrolled');
			await c.json('GET', path + '/policy', undefined, 403);
		}
	}
	expect((await c.json('POST', enroll, write({ base_revision: 1 }))).enrollment.revision).toBe(2);
	expect(db().prepare('SELECT count(*) AS n FROM reminder_enrollments').get()).toEqual({ n: 20 });
});

it('accepts the 50th device and rolls back the installation for the 51st', async () => {
	const c = await enrolled();
	for (let n = 2; n <= 50; n++) await enrolled();
	const extra = signedInClient(db());
	expect((await extra.json('POST', enroll, write({ timezone }), 422)).error.message).toContain(
		'too many reminder devices'
	);
	expect(extra.jar.has('__Host-listapp-device')).toBe(false);
	expect(db().prepare('SELECT count(*) AS n FROM reminder_installations').get()).toEqual({ n: 50 });
	await c.json('POST', enroll, write({ base_revision: 1 }));
});

it.each([
	['revoked', 'UPDATE room_access_tokens SET revoked_at=CURRENT_TIMESTAMP'],
	[
		'another room',
		`INSERT INTO rooms(name,slug,password_hash) VALUES ('Other','other','unused'); UPDATE room_access_tokens SET room_id=2`
	],
	['missing', 'DELETE FROM room_access_tokens'],
	['old token version', 'UPDATE room_access_tokens SET authorization_version=2'],
	['old enrollment version', 'UPDATE reminder_enrollments SET authorization_version=2']
])('a new valid login cannot revive a grant with a %s token', async (_, damage) => {
	const c = await enrolled();
	db().exec(damage);
	grantRoom(db(), c, 'home');
	expect((await c.json('GET', prefs)).enrollment.state).toBe('needs_resume');
	const { item_uid } = await stockedList(c);
	expect(await c.json('POST', preview, { item_uid })).toMatchObject({
		disabled_reasons: ['needs_resume', 'undated'],
		entries: []
	});
	expect((await c.json('POST', enroll, write({ base_revision: 1 }))).enrollment.state).toBe(
		'active'
	);
});

it('expires at the earlier of token and device expiry, and only reactivates a lapsed grant', async () => {
	const set = clock();
	const c = signedInClient(db());
	db().exec("UPDATE room_access_tokens SET created_at='2025-12-31 10:00:00'");
	const first = await c.json('POST', enroll, write({ timezone }));
	expect(first.enrollment.activated_at).toBe(start);
	expect(db().prepare('SELECT expires_at FROM reminder_installations').get()).toEqual({
		expires_at: '2027-01-01T10:00:00Z'
	});
	set(next);
	const renewed = await c.json('POST', enroll, write({ base_revision: 1 }));
	expect(renewed.enrollment.activated_at).toBe(start);
	set('2026-12-31T09:59:59.999Z');
	expect((await c.json('GET', prefs)).enrollment.state).toBe('active');
	set('2026-12-31T10:00:00Z');
	expect((await c.json('GET', prefs)).enrollment.state).toBe('needs_resume');
	grantRoom(db(), c, 'home');
	db().exec(
		"UPDATE room_access_tokens SET created_at='2026-12-31 10:00:01' WHERE token_hash NOT IN (SELECT token_hash FROM reminder_enrollments)"
	);
	const resumed = await c.json('POST', enroll, write({ base_revision: 2 }));
	expect(resumed.enrollment).toMatchObject({
		activated_at: '2026-12-31T10:00:00Z',
		state: 'active'
	});
	expect(db().prepare('SELECT expires_at FROM reminder_enrollments').get()).toEqual({
		expires_at: '2027-12-31T10:00:00Z'
	});
	set('2027-12-31T10:00:00Z');
	expect((await c.json('GET', prefs)).enrollment.state).toBe('not_enrolled');
});

it('changes the all-day cutoff on time edits and both cutoffs on zone edits, not on pause or redundant saves', async () => {
	const set = clock();
	const c = await enrolled();
	const settings = db().prepare(
		'SELECT anchor_activated_at,timezone_activated_at FROM reminder_installations'
	);
	const patch = async (base_revision: number, fields: Record<string, unknown>) =>
		(await c.json('PATCH', device, write({ base_revision, ...fields }))).device;
	set(next);
	await c.json('POST', enroll, write({ base_revision: 1, timezone: 'UTC' }), 422);
	expect((await patch(1, { timezone, paused: false, all_day_time: '09:00' })).revision).toBe(1);
	expect(await patch(1, { paused: true, overdue_repeat_days: 2 })).toMatchObject({
		paused: true,
		revision: 2,
		overdue_repeat_days: 2
	});
	expect(settings.get()).toEqual({ anchor_activated_at: start, timezone_activated_at: start });
	expect(await patch(2, { all_day_time: '10:15' })).toMatchObject({
		paused: true,
		revision: 3,
		overdue_repeat_days: 2
	});
	expect(settings.get()).toEqual({ anchor_activated_at: next, timezone_activated_at: start });
	set(later);
	expect(await patch(3, { timezone: 'UTC' })).toMatchObject({ timezone: 'UTC', revision: 4 });
	expect(settings.get()).toEqual({ anchor_activated_at: later, timezone_activated_at: later });
	expect(await patch(4, { paused: false, overdue_repeat_days: null })).toMatchObject({
		paused: false,
		revision: 5,
		overdue_repeat_days: null
	});
});

it('synchronizes room policy and settings without changing other devices, unrelated cutoffs or no-op revisions', async () => {
	const set = clock();
	const c = await enrolled(),
		other = await enrolled();
	const before = await other.json('GET', prefs);
	const cutoffs = db().prepare(
		'SELECT policy_activated_at,summary_activated_at FROM reminder_enrollments ORDER BY installation_id'
	);
	expect((await c.json('GET', policy)).policy).toMatchObject({
		revision: 0,
		activated_at: '2026-01-01T10:00:00.000Z',
		summary_enabled: true
	});
	const patch = async (base_revision: number, fields: Record<string, unknown>) =>
		(await c.json('PATCH', prefs, write({ base_revision, ...fields }))).enrollment;
	set(next);
	expect((await patch(1, { mode: 'daily_summary', summary_time: '09:00' })).revision).toBe(1);
	expect((await patch(1, { mode: 'scheduled' })).revision).toBe(2);
	const scheduled = (await c.json('GET', policy)).policy;
	expect(scheduled).toMatchObject({
		revision: 1,
		preset: 'scheduled',
		summary_enabled: false,
		activated_at: next,
		rules: [{ key: 'calendar:1d' }, { key: 'at-due' }]
	});
	expect(cutoffs.all()[0]).toEqual({ policy_activated_at: next, summary_activated_at: start });
	set(later);
	expect((await patch(2, { summary_time: '10:30' })).revision).toBe(3);
	expect((await c.json('GET', policy)).policy).toEqual({
		...scheduled,
		revision: 2,
		activated_at: later
	});
	expect(cutoffs.all()[0]).toEqual({ policy_activated_at: later, summary_activated_at: later });
	const put = async (base_revision: number, fields: Record<string, unknown>) =>
		(
			await c.json(
				'PUT',
				policy,
				write({ base_revision, state: 'replace', preset: 'daily_summary', ...fields })
			)
		).policy;
	set('2026-01-04T10:00Z');
	expect(await put(2, {})).toMatchObject({ revision: 3, summary_enabled: true, rules: [] });
	expect(cutoffs.all()[0].summary_activated_at).toBe(later);
	expect((await c.json('GET', prefs)).enrollment).toMatchObject({
		revision: 4,
		mode: 'daily_summary',
		summary_time: '10:30'
	});
	const changed = await put(3, { summary_time: '08:00' });
	expect(changed.revision).toBe(4);
	expect(await put(4, { summary_time: '08:00' })).toEqual(changed);
	expect((await c.json('GET', prefs)).enrollment).toMatchObject({
		revision: 5,
		summary_time: '08:00'
	});
	expect(cutoffs.all()[0].summary_activated_at).toBe('2026-01-04T10:00:00.000Z');
	expect(await other.json('GET', prefs)).toEqual(before);
	expect(cutoffs.all()[1]).toEqual({ policy_activated_at: start, summary_activated_at: start });
});

it('updates only this room on resume, leaving an unchanged policy and opt-out cutoff alone', async () => {
	const set = clock();
	const c = await enrolled();
	db().exec("INSERT INTO rooms(name,slug,password_hash) VALUES('Other','other','unused')");
	grantRoom(db(), c, 'other');
	const other = '/rooms/other/reminders';
	await c.json('POST', other + '/enrollment', write({}));
	const original = await c.json('GET', other + '/preferences');
	set(next);
	await c.json('PATCH', prefs, write({ base_revision: 1, opted_out: true }));
	expect((await c.json('GET', policy)).policy.revision).toBe(0);
	await c.json('POST', enroll, write({ base_revision: 2, summary_time: '11:00' }));
	expect((await c.json('GET', policy)).policy).toMatchObject({ revision: 1, activated_at: next });
	set(later);
	await c.json('POST', enroll, write({ base_revision: 3 }));
	expect((await c.json('GET', policy)).policy).toMatchObject({ revision: 1, activated_at: next });
	expect(await c.json('GET', other + '/preferences')).toEqual(original);
	expect(
		db().prepare('SELECT summary_activated_at FROM reminder_enrollments ORDER BY room_id').all()
	).toEqual([{ summary_activated_at: next }, { summary_activated_at: start }]);
});
it('replays an existing policy fingerprint after defaults, field order and UUID spelling are normalized', async () => {
	const c = await enrolled();
	const op_id = '12345678-90ab-4cde-8123-456789abcdef';
	const body = {
		op_id,
		base_revision: 0,
		state: 'replace',
		preset: 'custom',
		rules: [{ amount: 2, unit: 'days', kind: 'relative' }]
	};
	const saved = await c.json('PUT', policy, body);
	// Independent fixture: legacy compact, sorted JSON plus the room:None: namespace.
	expect(
		db().prepare('SELECT request_hash FROM reminder_processed_ops WHERE op_id=?').get(op_id)
	).toEqual({ request_hash: 'a4102ad9306ee09705e77829ae23a06cbd44e64daf40787fe559bbf2c0d223b6' });
	const replay = {
		...body,
		op_id: op_id.toUpperCase().replaceAll('-', ''),
		summary_enabled: false,
		summary_time: null
	};
	expect(await c.json('PUT', policy, replay)).toEqual(saved);
	await c.json('PUT', policy, { ...replay, summary_enabled: true }, 409);
	expect((await c.json('GET', policy)).policy.revision).toBe(1);
});

it('keeps unchanged fixed rules when reordered, rejects invalid drafts and explains disabled previews', async () => {
	const set = clock();
	const c = await enrolled();
	const target = await stockedList(c);
	const { item_uid } = target;
	const item_id = db().prepare('SELECT id FROM items').get()!.id;
	const path = base + '/items/' + item_uid + '/policy';
	const fixed = { kind: 'fixed', date: '2026-02-02', time: '10:00', timezone: 'UTC' };
	const relative = { kind: 'relative', unit: 'hours', amount: 2 };
	const draft = { state: 'replace', preset: 'custom', rules: [fixed, relative] };
	const saved = await c.json('PUT', path, write({ base_revision: 0, ...draft }));
	expect(saved.policy.summary_enabled).toBe(false);
	set(next);
	expect(
		await c.json('PUT', path, write({ ...draft, base_revision: 1, rules: [relative, fixed] }))
	).toEqual(saved);
	const changed = await c.json(
		'PUT',
		path,
		write({ ...draft, base_revision: 1, rules: [relative, { ...fixed, time: '11:00' }] })
	);
	expect(changed.policy.revision).toBe(2);
	expect(changed.policy.rules[1].id).not.toEqual(saved.policy.rules[0].id);
	const invalid = { ...draft, rules: [{ ...fixed, date: '2026-01-02' }] };
	for (const response of [
		await c.json('PUT', path, write({ ...invalid, base_revision: 2 }), 422),
		await c.json('POST', preview, { item_uid, draft: invalid }, 422)
	])
		expect(response.error.message).toContain('future');
	await c.submit(op('item.set_done', { ...target, done: true }));
	expect(await c.json('POST', preview, { item_id, draft: { state: 'off' } })).toMatchObject({
		entries: [],
		disabled_reasons: ['undated', 'completed', 'policy_off']
	});
	expect(await c.json('GET', path)).toEqual(changed);
});

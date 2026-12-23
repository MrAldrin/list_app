import { expect, it, vi } from 'vitest';
import {
	client,
	id,
	signedInClient,
	password,
	op,
	room,
	serverDatabase,
	session,
	stockedList
} from '../test-support/server';
import { draftPolicy, samePolicy, type PolicyDraft, type PolicyView } from './reminder-rules';
import { instantText, validateZone, wallInstant } from './zoned-time';
import { hashToken } from './room-cookies';

const db = serverDatabase({ fastRoomHashes: true });
const base = room + '/reminders',
	enroll = base + '/enrollment',
	prefs = base + '/preferences',
	device = prefs + '/device',
	preview = base + '/preview';
const timezone = 'Europe/Oslo';
const write = (fields: Record<string, unknown>) => ({ op_id: id(), ...fields });
const initial: PolicyView = {
	scope: 'item',
	state: 'inherit',
	preset: null,
	rules: [],
	revision: 0,
	activated_at: null,
	summary_enabled: false
};
const relative = (amount: number, unit: 'minutes' | 'hours' | 'days' | 'weeks') => ({
	kind: 'relative' as const,
	amount,
	unit
});
const fixed = { kind: 'fixed' as const, date: '2027-03-28', time: '02:30', timezone };
const custom = (...rules: NonNullable<PolicyDraft['rules']>): PolicyDraft => ({
	state: 'replace',
	preset: 'custom',
	rules
});

it('resolves gaps at the transition, folds at their first instant and offsets across year boundaries', () => {
	for (const [date, time, zone, expected] of [
		['2027-03-28', '02:30', timezone, '2027-03-28T01:00:00.000Z'],
		['2027-10-31', '02:30', timezone, '2027-10-31T00:30:00.000Z'],
		['2026-10-04', '02:15', 'Australia/Sydney', '2026-10-03T16:00:00.000Z'],
		['2026-01-01', '00:01', 'Pacific/Kiritimati', '2025-12-31T10:01:00.000Z'],
		['2026-12-31', '23:30', 'America/New_York', '2027-01-01T04:30:00.000Z']
	])
		expect(instantText(wallInstant(Temporal.PlainDate.from(date), time, zone))).toBe(expected);
	for (const zone of ['', '+01:00', '../UTC', 'Bad/Zone', ' UTC'])
		expect(() => validateZone(zone)).toThrow();
	expect(() => wallInstant(Temporal.PlainDate.from('0001-01-01'), '00:00', 'Asia/Tokyo')).toThrow();
});
it('normalizes relative units without changing input or treating a calendar day as 24 elapsed hours', () => {
	const now = Temporal.Instant.from('2026-01-01T00:00Z');
	const rules = [
		relative(24, 'hours'),
		relative(1, 'days'),
		relative(2, 'weeks'),
		relative(0, 'minutes')
	];
	const copy = structuredClone(rules);
	const policy = draftPolicy(custom(...rules), initial, now);
	expect(policy.rules.map((r) => r.kind === 'relative' && r.key)).toEqual([
		'elapsed:1440m',
		'calendar:1d',
		'calendar:14d',
		'at-due'
	]);
	expect(rules).toEqual(copy);
	expect(initial.rules).toEqual([]);
	expect(samePolicy(policy, draftPolicy(custom(...rules.reverse()), policy, now))).toBe(true);
	for (const pair of [
		[relative(60, 'minutes'), relative(1, 'hours')],
		[relative(7, 'days'), relative(1, 'weeks')],
		[relative(0, 'days'), relative(0, 'hours')]
	])
		expect(() => draftPolicy(custom(...pair), initial, now)).toThrow(/Duplicate/);
	for (const draft of [
		{ state: 'replace' },
		{ state: 'inherit', preset: 'custom' },
		{ state: 'off', summary_enabled: true },
		{ state: 'replace', preset: 'scheduled', rules: [fixed] }
	] as const)
		expect(() => draftPolicy(draft, initial, now)).toThrow();
});
it('reserves fixed identities before matching wall intent and never reactivates unchanged past rules', () => {
	const now = Temporal.Instant.from('2026-01-01T00:00Z'),
		later = Temporal.Instant.from('2028-01-01T00:00Z');
	const first = draftPolicy(custom(fixed), initial, now);
	const stored = first.rules[0];
	if (stored.kind !== 'fixed') throw Error('Expected a fixed reminder');
	expect(stored).toMatchObject({
		instant: '2027-03-28T01:00:00.000Z',
		activation: '2026-01-01T00:00:00.000Z'
	});
	const known = { ...fixed, id: stored.id };
	for (const input of [fixed, known])
		expect(draftPolicy(custom(input), first, later)).toEqual(first);
	expect(() => draftPolicy(custom(fixed), initial, later)).toThrow(/future/);
	expect(() => draftPolicy(custom({ ...fixed, id: id() }), first, now)).toThrow(/Unknown/);
	expect(() => draftPolicy(custom(known, known), first, now)).toThrow(/once/);
	expect(() => draftPolicy(custom(known, { ...fixed, time: '02:15' }), first, now)).toThrow(
		/same time/
	);
	const moved = { ...known, time: '05:00' };
	for (const draft of [custom(fixed, moved), custom(moved, fixed)]) {
		const next = draftPolicy(draft, first, now);
		expect(next.rules).toHaveLength(2);
		expect(next.rules).not.toContainEqual(expect.objectContaining({ id: stored.id }));
	}
});
it('binds enrollment to the device and room, isolates revisions and cannot reactivate a cut grant by replay', async () => {
	const a = signedInClient(db()),
		b = signedInClient(db());
	expect(await a.json('GET', prefs)).toEqual({
		enrollment: { state: 'not_enrolled', revision: null }
	});
	expect(await a.json('GET', device)).toEqual({ device: null });
	for (const fields of [{}, { timezone: 'Missing/Zone' }, { timezone, extra: true }])
		await a.json('POST', enroll, write(fields), 422);
	expect(db().prepare('SELECT * FROM reminder_installations').all()).toEqual([]);
	const body = write({ timezone, mode: 'scheduled' });
	const first = await a.json('POST', enroll, body);
	expect(first.enrollment).toMatchObject({ state: 'active', revision: 1, mode: 'scheduled' });
	const secret = a.jar.get('__Host-listapp-device')!;
	expect(db().prepare('SELECT secret_hash FROM reminder_installations').get()).toEqual({
		secret_hash: hashToken(secret)
	});
	expect(JSON.stringify(first)).not.toContain(secret);
	expect(await a.json('POST', enroll, body)).toEqual(first);
	await a.json('POST', enroll, { ...body, timezone: 'UTC' }, 409);
	await a.json('PATCH', prefs, { op_id: body.op_id, base_revision: 1 }, 409);
	expect(await b.json('GET', device)).toEqual({ device: null });
	await b.json('POST', enroll, body);
	const settings = {
		base_revision: 1,
		op_id: body.op_id,
		paused: true,
		quiet_hours: { start: '22:00', end: '07:30' },
		daily_cap: 9,
		spacing_minutes: 5,
		content_privacy: 'counts',
		overdue_repeat_days: 7,
		all_day_time: '09:30'
	};
	const saved = await a.json('PATCH', device, settings);
	expect(saved.device).toMatchObject({
		revision: 2,
		paused: true,
		content_privacy: 'counts',
		quiet_hours: settings.quiet_hours
	});
	expect(await a.json('PATCH', device, settings)).toEqual(saved);
	expect((await b.json('GET', device)).device.paused).toBe(false);
	await a.json('PATCH', device, write({ base_revision: 1, paused: false }), 409);
	for (const patch of [
		{ daily_cap: 0 },
		{ daily_cap: 51 },
		{ daily_cap: 1.5 },
		{ all_day_time: '24:00' },
		{ content_privacy: 'public' },
		{ spacing_minutes: 0 },
		{ spacing_minutes: 1.5 },
		{ overdue_repeat_days: 0 },
		{ overdue_repeat_days: 1.5 },
		{ spacing_minutes: 61 },
		{ overdue_repeat_days: 31 },
		{ quiet_hours: { start: '10:00', end: '10:00' } },
		{ paused: 1 },
		{ timezone: 'Unknown/Zone' }
	])
		await a.json('PATCH', device, write({ base_revision: 2, ...patch }), 422);
	expect(await a.json('GET', device)).toEqual(saved);
	const cleared = await a.json('PATCH', device, write({ base_revision: 2, quiet_hours: null }));
	expect(cleared.device.quiet_hours).toBeNull();
	await a.json('DELETE', session, undefined, 204);
	await a.json('GET', prefs, undefined, 401);
	await a.signIn();
	expect((await a.json('POST', enroll, body)).enrollment).toEqual({
		...first.enrollment,
		state: 'needs_resume'
	});
	expect((await a.json('GET', prefs)).enrollment).toMatchObject({
		state: 'needs_resume',
		revision: 2
	});
	expect((await b.json('GET', prefs)).enrollment.state).toBe('active');
	const opted = await a.json('PATCH', prefs, write({ base_revision: 2, opted_out: true }));
	expect(opted.enrollment.state).toBe('opted_out');
	const resumed = await a.json('POST', enroll, write({ base_revision: 3 }));
	expect(resumed.enrollment).toMatchObject({ state: 'active', revision: 4 });
	expect(await a.json('GET', device)).toEqual(cleared);
	expect(db().prepare('SELECT * FROM processed_ops').all()).toEqual([]);
});
it('only explicit enrollment renews an expired grant and a lost installation needs fresh settings', async () => {
	const c = signedInClient(db());
	await c.json('POST', enroll, write({ timezone }));
	const update = write({ base_revision: 1, summary_time: '07:30', mode: 'scheduled' });
	const saved = await c.json('PATCH', prefs, update);
	expect(saved.enrollment).toMatchObject({ revision: 2, summary_time: '07:30', mode: 'scheduled' });
	expect(await c.json('PATCH', prefs, update)).toEqual(saved);
	await c.json('PATCH', prefs, write({ base_revision: 1, mode: 'quiet' }), 409);
	const expiry = '2001-01-01T00:00:00Z';
	db().prepare('UPDATE reminder_enrollments SET expires_at=?').run(expiry);
	expect((await c.json('GET', prefs)).enrollment.state).toBe('needs_resume');
	expect((await c.json('PATCH', prefs, update)).enrollment.state).toBe('needs_resume');
	expect(db().prepare('SELECT expires_at FROM reminder_enrollments').get()).toEqual({
		expires_at: expiry
	});
	const resume = write({ base_revision: 2 });
	const renewed = await c.json('POST', enroll, resume);
	expect(renewed.enrollment).toMatchObject({
		state: 'active',
		revision: 3,
		summary_time: '07:30',
		mode: 'scheduled'
	});
	const secret = c.jar.get('__Host-listapp-device');
	db().prepare('UPDATE reminder_installations SET expires_at=?').run(expiry);
	expect(await c.json('GET', device)).toEqual({ device: null });
	expect((await c.json('GET', prefs)).enrollment.state).toBe('not_enrolled');
	await c.json('PATCH', prefs, update, 403);
	await c.json('PATCH', device, write({ base_revision: 1, paused: true }), 403);
	await c.json('POST', enroll, resume, 422);
	expect(c.jar.get('__Host-listapp-device')).toBe(secret);
	expect(db().prepare('SELECT expires_at FROM reminder_installations').all()).toEqual([
		{ expires_at: expiry }
	]);
	await c.json('POST', enroll, write({ timezone }));
	expect(c.jar.get('__Host-listapp-device')).not.toBe(secret);
	expect(db().prepare('SELECT id FROM reminder_installations').all()).toHaveLength(2);
});

it('keeps one device across rooms without sharing room grants or personal operation answers', async () => {
	const c = signedInClient(db());
	db().exec(
		"INSERT INTO rooms(name,slug,password_hash) SELECT 'Other','other',password_hash FROM rooms"
	);
	const other = '/rooms/other/reminders';
	const body = write({ timezone, mode: 'quiet' });
	await c.json('POST', enroll, body);
	await c.json('GET', other + '/preferences', undefined, 401);
	await c.json('POST', '/rooms/other/session', { password });
	expect((await c.json('GET', other + '/preferences')).enrollment.state).toBe('not_enrolled');
	const rhs = await c.json('POST', other + '/enrollment', { ...body, mode: 'scheduled' });
	expect(rhs.enrollment.mode).toBe('scheduled');
	const opt = await c.json('PATCH', prefs, write({ base_revision: 1, opted_out: true }));
	const changed = await c.json('PATCH', device, write({ base_revision: 1, all_day_time: '13:25' }));
	expect(await c.json('GET', prefs)).toEqual(opt);
	expect(opt.enrollment).toMatchObject({ state: 'opted_out', mode: 'quiet' });
	expect(await c.json('GET', other + '/preferences/device')).toEqual(changed);
	expect(await c.json('GET', other + '/preferences')).toEqual(rhs);
	expect(db().prepare('SELECT id FROM reminder_installations').all()).toHaveLength(1);
	expect(db().prepare('SELECT room_id FROM reminder_enrollments').all()).toHaveLength(2);
});
it('previews inherited, overridden and disabled policies without leaking device settings into room changes', async () => {
	const c = signedInClient(db());
	const target = await stockedList(c);
	const list = `${base}/lists/${target.list_uid}/policy`,
		item = `${base}/items/${target.item_uid}/policy`;
	const input = { item_uid: target.item_uid };
	const day = Temporal.Now.plainDateISO(timezone).add({ days: 10 }).toString();
	const edited = await c.submit(
		op('item.edit', {
			...target,
			name: 'Milk',
			description: '',
			date: day,
			due_time: '09:00',
			due_timezone: timezone,
			base_seq: 999
		})
	);
	expect(edited.status).toBe('applied');
	const before = await c.feed();
	await client().json('POST', preview, input, 401);
	await c.json('POST', enroll, write({ timezone, mode: 'scheduled' }));
	expect((await c.json('GET', item)).effective.scope).toBe('room');
	const schedule = await c.json('POST', preview, input);
	expect(schedule.entries).toHaveLength(2);
	const disable = write({ state: 'off', base_revision: 0 });
	const saved = await c.json('PUT', list, disable);
	expect(saved.policy.revision).toBe(1);
	expect(await c.json('PUT', list, disable)).toEqual(saved);
	expect((await c.json('POST', preview, input)).disabled_reasons).toEqual(['policy_off']);
	const draft = custom(relative(1, 'hours'), relative(0, 'days'));
	const forecast = await c.json('POST', preview, { ...input, draft });
	expect(forecast.entries).toHaveLength(2);
	expect((await c.json('GET', item)).effective.scope).toBe('list');
	const replacement = write({ base_revision: 0, ...draft });
	const put = await c.json('PUT', item, replacement);
	expect(put.effective.scope).toBe('item');
	expect(await c.json('PUT', item, write({ base_revision: 1, ...draft }))).toEqual(put);
	await c.json('PUT', item, write({ base_revision: 0, state: 'inherit' }), 409);
	const reset = await c.json('PUT', item, write({ base_revision: 1, state: 'inherit' }));
	expect(reset.policy.revision).toBe(2);
	expect(reset.effective.scope).toBe('list');
	await c.json('PUT', list, write({ base_revision: 1, state: 'inherit' }));
	const summary = await c.json(
		'PUT',
		base + '/policy',
		write({ base_revision: 0, state: 'replace', preset: 'daily_summary', summary_time: '09:00' })
	);
	expect(summary.policy.revision).toBe(1);
	expect((await c.json('POST', preview, input)).entries[0].kind).toBe('summary');
	await c.json('PATCH', device, write({ base_revision: 1, paused: true }));
	expect((await c.json('POST', preview, input)).disabled_reasons).toContain('device_paused');
	expect(await c.feed()).toEqual(before);
	await c.submit(op('item.delete', target));
	await c.json('PUT', item, replacement, 404);
	await c.json('POST', preview, input, 404);
});
it('finds a list or item by number or UID, only in the current room and with its own policy', async () => {
	const c = signedInClient(db());
	// The fixed reminder must be in the future at the time of the write.
	using clock = vi.spyOn(Temporal.Now, 'instant');
	clock.mockReturnValue(Temporal.Instant.from('2027-03-01T00:00Z'));
	const { list_uid, item_uid } = await stockedList(c);
	const second = id();
	await c.submit(op('item.add', { list_uid, uid: second, name: 'Bread' }));
	db().exec(
		"INSERT INTO rooms(name,slug,password_hash) SELECT 'Other','other',password_hash FROM rooms;INSERT INTO lists(name,slug,room_id,share_token) VALUES('Private','private',2,'test-only')"
	);
	const hidden = db().prepare("SELECT id,uid FROM lists WHERE slug='private'").get()!;
	await c.json('POST', enroll, write({ timezone }));
	const path = (scope: string, target: unknown) => `${base}/${scope}/${target}/policy`;
	const number = (uid: string) => db().prepare('SELECT id FROM items WHERE uid=?').get(uid)!.id;
	const off = write({ state: 'off', base_revision: 0 });
	const saved = await c.json('PUT', path('items', item_uid), off);
	for (const target of [number(item_uid), item_uid.toUpperCase(), item_uid.replaceAll('-', '')])
		expect(await c.json('GET', path('items', target))).toEqual(saved);
	expect((await c.json('GET', path('items', second))).policy).toMatchObject({
		state: 'inherit',
		revision: 0
	});
	expect((await c.json('GET', path('lists', list_uid))).policy.revision).toBe(0);
	expect((await c.json('GET', base + '/policy')).policy.revision).toBe(0);
	for (const target of [hidden.id, hidden.uid, id(), 'bad', '1.5'])
		await c.json('GET', path('lists', target), undefined, 404);
	for (const target of [id(), 'bad', 999, `${number(item_uid)}.0`, `+${number(item_uid)}`])
		await c.json('GET', path('items', target), undefined, 404);
	const custom = await c.json(
		'PUT',
		path('items', second),
		write({ base_revision: 0, state: 'replace', preset: 'custom', rules: [fixed] })
	);
	expect(await c.json('GET', path('items', second))).toEqual(custom);
	expect(custom.policy.rules).toMatchObject([{ ...fixed, instant: '2027-03-28T01:00:00.000Z' }]);
});
it('stops reminders only for the room whose password changes, and keeps an opt-out', async () => {
	const a = signedInClient(db()),
		b = signedInClient(db());
	db().exec(
		"INSERT INTO rooms(name,slug,password_hash) SELECT 'Other','other',password_hash FROM rooms"
	);
	const other = '/rooms/other';
	await a.json('POST', other + '/session', { password });
	for (const path of [enroll, other + '/reminders/enrollment'])
		await a.json('POST', path, write({ timezone }));
	await b.json('POST', enroll, write({ timezone }));
	await b.json('PATCH', prefs, write({ base_revision: 1, opted_out: true }));
	await a.json('POST', room + '/password', { current_password: password, new_password: 'next' });
	expect((await a.json('GET', prefs)).enrollment).toMatchObject({
		state: 'needs_resume',
		revision: 2
	});
	expect((await a.json('GET', other + '/reminders/preferences')).enrollment).toMatchObject({
		state: 'active',
		revision: 1
	});
	await b.json('POST', session, { password: 'next' });
	expect((await b.json('GET', prefs)).enrollment.state).toBe('opted_out');
});

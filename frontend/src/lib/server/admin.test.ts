import { it, expect, vi } from 'vitest';
import { client, member, password, session, serverDatabase } from '../test-support/server';
import { hashToken } from './room-cookies';

const db = serverDatabase({ fastRoomHashes: true });
const admin = '/admin/session',
	rooms = '/admin/rooms',
	invitations = '/admin/invitations';
async function administrator() {
	const c = client();
	expect(await c.json('POST', admin, { password })).toEqual({});
	return c;
}

it('authenticates before reading admin bodies, separates grants and refuses tampered and expired sessions', async () => {
	const c = await member();
	for (const path of [rooms, invitations, rooms + '/gone/password', invitations + '/bad/revoke'])
		expect((await c.json('POST', path, { bad: true }, 401)).error.code).toBe('admin_required');
	expect((await c.json('POST', admin, { password: ' ' + password }, 401)).error.code).toBe(
		'invalid_password'
	);
	const a = await administrator();
	const key = '__Host-listapp-admin';
	const token = a.jar.get(key)!;
	expect(token).toMatch(/^v2\.\d+\.[a-f0-9]{32}\.[a-f0-9]{64}$/);
	await a.json('GET', session, undefined, 401);
	await a.json('POST', admin, { password: 'bad' }, 401);
	await a.json('GET', admin);
	expect(a.jar.get(key)).toBe(token);
	for (const bad of [
		'v1.' + token.slice(3),
		token + 'x',
		token.slice(0, -1) + '!',
		token.replace(/^v2\.\d+/, 'v2.9999999999'),
		'x'.repeat(257)
	]) {
		a.jar.set(key, bad);
		await a.json('GET', admin, undefined, 401);
		expect(a.jar.has(key)).toBe(false);
	}
	a.jar.set(key, token);
	const now = vi.spyOn(Date, 'now').mockReturnValue(Number(token.split('.')[1]) * 1000);
	try {
		await a.json('GET', admin, undefined, 401);
	} finally {
		now.mockRestore();
	}
	await c.json('POST', admin, { password });
	await c.json('DELETE', admin, undefined, 204);
	await c.json('GET', session);
});
it('admin room lifecycle validates lengths, sorts the overview and invalidates active sessions on reset', async () => {
	const a = await administrator(),
		c = await member();
	for (const body of [
		{ name: '', password },
		{ name: 'a'.repeat(101), password },
		{ name: 'Cabin', password: 'abc' }
	])
		await a.json('POST', rooms, body, 422);
	const { room } = await a.json('POST', rooms, { name: '\u0085cabin  ', password: ' ab ' });
	expect(room.name).toBe('cabin');
	expect((await a.json('GET', rooms)).rooms.map((r: { name: string }) => r.name)).toEqual([
		'cabin',
		'Home'
	]);
	await a.json('GET', `/rooms/${room.slug}/session`, undefined, 401);
	const reset = rooms + '/home/password';
	await a.json('POST', reset, { new_password: 'xx' }, 422);
	await c.json('GET', session);
	await a.json('POST', reset, { new_password: 'secret' });
	await c.json('GET', session, undefined, 401);
	await c.json('POST', session, { password: 'secret' });
	await a.json('DELETE', rooms + '/home', undefined, 204);
	await c.json('GET', session, undefined, 401);
	await a.json('DELETE', rooms + '/home', undefined, 404);
	expect(db().prepare('select name from rooms').all()).toEqual([{ name: 'cabin' }]);
});
it('issues invites only once in clear, refuses expired and revoked tokens alike, and retains recent history', async () => {
	const a = await administrator(),
		v = client();
	const first = await a.json('POST', invitations, {});
	const { invitation, token } = first;
	expect(token).toMatch(/^[\w-]{43}$/);
	expect(Date.parse(invitation.expires_at) - Date.parse(invitation.created_at)).toBe(7 * 86400000);
	expect(db().prepare('select token_hash from room_invitations').get()).toEqual({
		token_hash: hashToken(token)
	});
	await v.json('GET', `/invitations/${token}`);
	const revoke = `${invitations}/${invitation.id}/revoke`;
	await a.json('POST', revoke, { bad: 1 }, 422);
	await a.json('POST', invitations + '/bad/revoke', {}, 422);
	for (let i = 0; i < 2; i++) await a.json('POST', revoke, {});
	const denied = await v.json('GET', `/invitations/${token}`, undefined, 404);
	expect(denied.error.code).toBe('invitation_unavailable');
	expect(await v.json('GET', '/invitations/bad', undefined, 404)).toEqual(denied);
	const second = await a.json('POST', invitations, {});
	db().exec('UPDATE room_invitations SET expires_at=unixepoch()-1');
	expect(await v.json('GET', `/invitations/${second.token}`, undefined, 404)).toEqual(denied);
	const list = await a.json('GET', invitations);
	expect(list.invitations).toMatchObject([{ status: 'expired' }, { status: 'revoked' }]);
	expect(JSON.stringify(list)).not.toContain(token);
	db().exec('UPDATE room_invitations SET expires_at=0,revoked_at=0');
	expect((await a.json('GET', invitations)).invitations).toEqual([]);
});
it('rechecks an invitation after hashing and rolls back use counts when room creation fails', async () => {
	const a = await administrator(),
		v = client();
	const { token } = await a.json('POST', invitations, {});
	const path = `/invitations/${token}/rooms`;
	const body = { name: ' New ', password };
	await v.json('POST', path, { ...body, password: 'bad' }, 422);
	db().exec("CREATE TRIGGER fail BEFORE INSERT ON rooms BEGIN SELECT RAISE(ABORT,'fail'); END");
	await v.json('POST', path, body, 503);
	expect(db().prepare('SELECT rooms_created FROM room_invitations').get()).toEqual({
		rooms_created: 0
	});
	db().exec('DROP TRIGGER fail;UPDATE room_invitations SET rooms_created=4');
	const { room } = await v.json('POST', path, body);
	expect(room.name).toBe('New');
	expect(v.jar.size).toBe(0);
	await v.json('POST', path, body, 404);
	expect((await a.json('GET', invitations)).invitations[0].status).toBe('inactive');
	db().exec('UPDATE room_invitations SET rooms_created=0');
	vi.spyOn(Bun.password, 'hash').mockImplementationOnce(async () => {
		db().exec('UPDATE room_invitations SET revoked_at=unixepoch()');
		return 'unused';
	});
	await v.json('POST', path, body, 404);
	expect(db().prepare('SELECT count(*) as n FROM rooms').get()).toEqual({ n: 2 });
});
it('limits admin attempts in one shared window and frees the slot of a correct password', async () => {
	const a = await administrator();
	for (let i = 0; i < 10; i++) await a.json('POST', admin, { password: 'bad' }, 401);
	const limited = await client().request('POST', admin, { password });
	expect(limited.status).toBe(429);
	expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
	expect(limited.headers.has('set-cookie')).toBe(false);
});
it('ends an admin session after exactly 30 minutes', async () => {
	const start = 1_800_000_000_000;
	const now = vi.spyOn(Date, 'now').mockReturnValue(start);
	try {
		const a = await administrator();
		const token = a.jar.get('__Host-listapp-admin')!;
		now.mockReturnValue(start + 30 * 60_000 - 1);
		await a.json('GET', admin);
		now.mockReturnValue(start + 30 * 60_000);
		await a.json('GET', admin, undefined, 401);
		// A stolen token with a later expiry does not match its signature.
		a.jar.set('__Host-listapp-admin', token.replace('v2.1800001800', 'v2.1800001801'));
		await a.json('GET', admin, undefined, 401);
	} finally {
		now.mockRestore();
	}
});
it('explains room name limits and refuses to reset a room that does not exist', async () => {
	const a = await administrator();
	const { token } = await a.json('POST', invitations, {});
	for (const [path, name, message] of [
		[rooms, ' ', 'Room name cannot be empty'],
		[rooms, 'a'.repeat(101), 'Room name can be at most 100 characters'],
		[`/invitations/${token}/rooms`, ' ', 'Room name must contain 1-100 characters.'],
		[`/invitations/${token}/rooms`, 'a'.repeat(101), 'Room name must contain 1-100 characters.']
	])
		expect((await a.json('POST', path, { name, password }, 422)).error.message).toBe(message);
	const { room } = await a.json('POST', rooms, { name: '😀'.repeat(100), password });
	expect(room.name).toBe('😀'.repeat(100));
	const gone = await a.json('POST', rooms + '/gone/password', { new_password: 'secret' }, 404);
	expect(gone.error.code).toBe('room_unavailable');
});
it('revokes only the chosen invitation, once, and expires the others on the second', async () => {
	const a = await administrator(),
		v = client();
	const [kept, cut] = [
		await a.json('POST', invitations, {}),
		await a.json('POST', invitations, {})
	];
	const revoke = `${invitations}/${cut.invitation.id}/revoke`;
	await a.json('POST', revoke, {});
	await v.json('GET', `/invitations/${kept.token}`);
	await v.json('GET', `/invitations/${cut.token}`, undefined, 404);
	db().exec('UPDATE room_invitations SET revoked_at=revoked_at-60 WHERE revoked_at IS NOT NULL');
	const [row] = (await a.json('GET', invitations)).invitations;
	expect(row).toMatchObject({ status: 'revoked', revoked_at: expect.stringMatching(/:\d\dZ$/) });
	await a.json('POST', revoke, {});
	expect((await a.json('GET', invitations)).invitations).toEqual([
		row,
		{ ...kept.invitation, status: 'active', revoked_at: null }
	]);
	const expiry = Date.parse(kept.invitation.expires_at);
	const now = vi.spyOn(Date, 'now').mockReturnValue(expiry - 1);
	try {
		await v.json('GET', `/invitations/${kept.token}`);
		now.mockReturnValue(expiry);
		await v.json('GET', `/invitations/${kept.token}`, undefined, 404);
	} finally {
		now.mockRestore();
	}
});

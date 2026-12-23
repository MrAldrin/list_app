/** Room operations over HTTP. Use disposable databases only. */
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { expect, test } from './support/fixtures';
import { answer, member, op, reused, storage } from './support/room-api';
import { TestServer } from './support/server';

test(
	'legacy answer is not replayed and expired rows are pruned',
	{ tag: '@own-server' },
	async ({ server }) => {
		// obligation: rule-success.ReplaySameOp
		// obligation: rule-success.RefuseReusedOpId
		const path = `/api/v1/rooms/${server.roomSlug}/ops`;
		const legacy = op('room.rename', { name: 'Kitchen' });
		{
			using db = storage(server);
			db.execute(
				"INSERT INTO processed_ops(op_id,room_id,request_hash,response_json) SELECT ?,id,?,'{}' FROM rooms",
				[legacy.op_id, '0'.repeat(64)]
			);
			db.execute(
				"INSERT INTO processed_ops(op_id,room_id,request_hash,response_json,created_at) SELECT ?,id,'old','{}','2000-01-01' FROM rooms",
				[randomUUID()]
			);
		}
		await server.restart();
		expect(server.query('SELECT op_id FROM processed_ops')).toEqual([[legacy.op_id]]);
		const client = await member(server);
		await reused(client, path, legacy);
		expect(server.query('SELECT name FROM rooms')).toEqual([['Home']]);
		const fresh = op('room.rename', { name: 'Pantry' });
		const expected = await answer(client, path, fresh);
		expect(expected.status).toBe('applied');
		expect(
			await answer(client, path, Object.fromEntries(Object.entries(fresh).toReversed()))
		).toEqual(expected);
		await reused(client, path, { ...fresh, op_id: fresh.op_id.replaceAll('-', '') });
	}
);

test('server never creates a missing database', { tag: '@own-server' }, async ({ tmpPath }) => {
	const server = await TestServer.create(tmpPath);
	// Bypass TestServer.start(), which intentionally creates the fixture.
	const result = spawnSync('bun', ['--no-env-file', server.entry], {
		cwd: tmpPath,
		env: server.env,
		timeout: 10_000,
		encoding: 'utf8'
	});
	expect(result.error).toBeUndefined();
	expect(result.status).not.toBe(0);
	expect(result.stderr).toContain('unable to open database file');
	expect(existsSync(server.database)).toBe(false);
});

for (const version of [null, '17.0.0'] as const) {
	test(
		`unsupported name key version stops before writes (${version})`,
		{ tag: '@own-server' },
		async ({ server }) => {
			await server.stop();
			{
				using db = storage(server);
				if (version === null) {
					db.execute('DELETE FROM item_name_key_metadata');
				} else {
					db.execute('UPDATE item_name_key_metadata SET unicode_version=?', [version]);
				}
				db.execute(
					"INSERT INTO processed_ops(op_id,room_id,request_hash,response_json,created_at) SELECT ?,id,'legacy','{}','2000-01-01' FROM rooms",
					[randomUUID()]
				);
			}
			const stored = server.query('SELECT * FROM processed_ops');
			await expect(server.start()).rejects.toThrow('Unsupported item-name key version');
			expect(server.query('SELECT * FROM processed_ops')).toEqual(stored);
		}
	);
}

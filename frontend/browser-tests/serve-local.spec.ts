/** The tool for tests on a phone (scripts/serve-local.ts) starts, seeds and stops the app. */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import path from 'node:path';
import { expect, test } from './support/fixtures';
import { FRONTEND, freePort, TestDatabase } from './support/server';

test('phone server seeds a new test database and stops on request', async ({ tmpPath }) => {
	const port = await freePort();
	const database = path.join(tmpPath, 'phone.db');
	const args = ['--skip-build', '--fresh', '--seed', '--db', database, '--port', String(port)];
	const tool = spawn('bun', ['--no-env-file', 'scripts/serve-local.ts', ...args], {
		cwd: FRONTEND,
		env: { ...process.env, APP_PASSWORD: 'phone-test-password' }
	});
	let output = '';
	for (const stream of [tool.stdout, tool.stderr])
		stream.on('data', (chunk: Buffer) => (output += chunk.toString()));
	const exited = once(tool, 'exit');
	const url = `http://127.0.0.1:${port}`;
	try {
		await expect(async () => {
			expect((await fetch(`${url}/healthz`)).status, output).toBe(200);
		}).toPass({ timeout: 30_000 });
		expect(output).toContain('Cabin: room code cabin-test');
		expect(output).toContain(`http://localhost:${port}/room/home-test`);
		using db = new TestDatabase(database, true);
		expect(db.execute('SELECT name, slug FROM rooms ORDER BY name')).toEqual([
			['Cabin', 'cabin-test'],
			['Home', 'home-test']
		]);
	} finally {
		tool.kill('SIGTERM');
		await exited;
	}
	await expect(fetch(`${url}/healthz`)).rejects.toThrow();
});

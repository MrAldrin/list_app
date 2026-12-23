import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import {
	DEFAULT_DB,
	phoneUrls,
	portInUseMessage,
	portIsFree,
	portOwnerPids,
	ROOT,
	roomCodes,
	serveHttpsUrls,
	serverEnv
} from './serve-local';

let dir: string;
beforeEach(() => (dir = mkdtempSync(path.join(tmpdir(), 'serve-local-'))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function run(...args: string[]) {
	return spawnSync('bun', ['--no-env-file', 'scripts/serve-local.ts', ...args], {
		encoding: 'utf8',
		timeout: 20_000
	});
}

/** Listen on a free port while `use` runs. */
async function whileListening(use: (port: number) => unknown): Promise<number> {
	const server = createServer().listen(0, '0.0.0.0');
	await once(server, 'listening');
	const address = server.address();
	if (address === null || typeof address === 'string') throw Error('No port');
	await use(address.port);
	server.close();
	await once(server, 'close');
	return address.port;
}

it('lists Tailscale first, and only its own address range as Tailscale', () => {
	expect(phoneUrls(['192.168.10.5', '100.63.0.1', '100.121.200.49'], 8080)).toEqual([
		'http://100.121.200.49:8080/  (Tailscale)',
		'http://192.168.10.5:8080/  (Wi-Fi/LAN)',
		'http://100.63.0.1:8080/  (Wi-Fi/LAN)'
	]);
});

it('finds the Tailscale HTTPS address that forwards to this port', () => {
	const status = {
		Web: {
			'laptop.tail.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:8080' } } }
		}
	};
	expect(serveHttpsUrls(status, 8080)).toEqual(['https://laptop.tail.ts.net/']);
	expect(serveHttpsUrls(status, 8081)).toEqual([]);
	expect(serveHttpsUrls({}, 8080)).toEqual([]);
	expect(serveHttpsUrls({ Web: null }, 8080)).toEqual([]);
});

it('reads .env, lets the shell win, and always uses the test database', () => {
	const dotenv = 'APP_PASSWORD="from file" # note\nKEEP=1\nDB_PATH=list.db\n';
	expect(serverEnv('/tmp/phone.db', 8081, dotenv, { KEEP: '2', DB_PATH: '/live.db' })).toEqual({
		APP_PASSWORD: 'from file',
		KEEP: '2',
		DB_PATH: '/tmp/phone.db',
		LISTR_TS_HOST: '0.0.0.0',
		LISTR_TS_PORT: '8081',
		LISTR_TS_PROTOCOL_HEADER: 'X-Forwarded-Proto'
	});
	expect(path.relative(ROOT, DEFAULT_DB)).toMatch(/^\.\./);
});

it('reads the room codes of a test database', () => {
	const database = path.join(dir, 'phone.db');
	const created = spawnSync('bun', ['--no-env-file', 'scripts/test-database.ts', '--browser'], {
		env: { ...process.env, DB_PATH: database, APP_PASSWORD: 'secret' }
	});
	expect(created.status).toBe(0);
	expect(roomCodes(database)).toEqual([
		{ name: 'Home', slug: expect.stringMatching(/^home-[0-9a-f]{6}$/) }
	]);
});

it('names the process that holds the port', () => {
	const ss =
		'LISTEN 0 1 0.0.0.0:8080 0.0.0.0:* users:(("a",pid=12,fd=3),("b",pid=7,fd=4))\n' +
		'LISTEN 0 1 0.0.0.0:8080 0.0.0.0:* users:(("a",pid=12,fd=5))\n';
	expect(portOwnerPids(ss)).toEqual([12, 7]);
	expect(portOwnerPids('')).toEqual([]);
	expect(portInUseMessage(8080, { pid: 1234, command: 'bun index.js' })).toBe(
		'Port 8080 is already in use by pid 1234: bun index.js\n' +
			'Stop that server first (Ctrl+C in its terminal, or kill 1234), ' +
			'or use --port for laptop-only testing.'
	);
	expect(portInUseMessage(8080)).toBe(
		'Port 8080 is already in use.\n' +
			'Stop that server first (Ctrl+C in its terminal), or use --port for laptop-only testing.'
	);
});

it('stops before the build when the port is busy', async () => {
	const port = await whileListening(async (busy) => {
		expect(await portIsFree(busy)).toBe(false);
		const { status, stdout, stderr } = run('--port', String(busy), '--db', path.join(dir, 'a.db'));
		expect(stderr).toContain(`Port ${busy} is already in use by pid ${process.pid}`);
		expect(stdout).not.toContain('Building');
		expect(status).toBe(1);
	});
	expect(await portIsFree(port)).toBe(true);
	expect(existsSync(path.join(dir, 'a.db'))).toBe(false);
});

it("refuses the repository's own database and an invalid port", () => {
	const own = path.join(ROOT, 'list.db');
	symlinkSync(own, path.join(dir, 'link.db'));
	const names = existsSync(own) ? [own, path.join(dir, 'link.db')] : [own];
	for (const name of names) expect(run('--db', name).stderr).toContain('separate test database');
	expect(run('--port', 'abc').stderr).toContain('Invalid --port');
});

/**
 * Build the app and serve it on the local network, for tests on a phone.
 * It uses a separate test database. Guide: docs/local-network-testing.md.
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir, networkInterfaces } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { parseArgs, parseEnv } from 'node:util';
import { seedTestData } from './seed-test-data';
import { createTestDatabase } from './test-database';

const FRONTEND = fileURLToPath(new URL('../', import.meta.url));
export const ROOT = path.dirname(path.resolve(FRONTEND));
export const DEFAULT_DB = path.join(homedir(), '.local/share/list_app/svelte-phone-test/list.db');
const ENTRY = path.join(FRONTEND, 'build-ts/index.js');

/** Tailscale gives each device an address in 100.64.0.0/10. */
function isTailscale(address: string): boolean {
	const [first, second] = address.split('.').map(Number);
	return first === 100 && second >= 64 && second < 128;
}

/** One line per address of this computer, Tailscale first. */
export function phoneUrls(addresses: string[], port: number): string[] {
	const label = (address: string) => (isTailscale(address) ? 'Tailscale' : 'Wi-Fi/LAN');
	return addresses
		.toSorted((a, b) => Number(isTailscale(b)) - Number(isTailscale(a)))
		.map((address) => `http://${address}:${port}/  (${label(address)})`);
}

function networkAddresses(): string[] {
	return Object.values(networkInterfaces())
		.flatMap((addresses) => addresses ?? [])
		.filter(({ family, internal }) => family === 'IPv4' && !internal)
		.map(({ address }) => address);
}

type ServeStatus = {
	Web?: Record<string, { Handlers?: Record<string, { Proxy?: string }> }> | null;
};

/** The Tailscale Serve HTTPS addresses that forward to this port. */
export function serveHttpsUrls(status: ServeStatus, port: number): string[] {
	const targets = [`http://127.0.0.1:${port}`, `http://localhost:${port}`];
	return Object.entries(status.Web ?? {})
		.filter(([, web]) => targets.includes(web.Handlers?.['/']?.Proxy ?? ''))
		.map(([host]) => `https://${host.replace(/:443$/, '')}/`);
}

function output(program: string, ...args: string[]): string {
	try {
		return execFileSync(program, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
	} catch {
		return ''; // The program is missing or has nothing to report.
	}
}

function tailscaleStatus(): ServeStatus {
	try {
		return JSON.parse(output('tailscale', 'serve', 'status', '--json') || '{}');
	} catch {
		return {};
	}
}

export async function portIsFree(port: number): Promise<boolean> {
	const probe = createServer();
	try {
		probe.listen({ port, host: '0.0.0.0', exclusive: true });
		await once(probe, 'listening');
	} catch {
		return false;
	}
	probe.close();
	await once(probe, 'close');
	return true;
}

/** The process ids in `ss -Hltnp` output, in order and without repeats. */
export function portOwnerPids(ss: string): number[] {
	return [...new Set([...ss.matchAll(/pid=(\d+)/g)].map(([, pid]) => Number(pid)))];
}

export type PortOwner = { pid: number; command: string };

function portOwner(port: number): PortOwner | undefined {
	const [pid] = portOwnerPids(output('ss', '-Hltnp', `sport = :${port}`));
	if (!pid) return undefined;
	try {
		const command = readFileSync(`/proc/${pid}/cmdline`, 'utf8');
		return { pid, command: command.split('\0').filter(Boolean).join(' ') };
	} catch {
		return { pid, command: 'unknown command' };
	}
}

export function portInUseMessage(port: number, owner?: PortOwner): string {
	const by = owner ? ` by pid ${owner.pid}: ${owner.command}` : '.';
	const kill = owner ? `, or kill ${owner.pid}` : '';
	return (
		`Port ${port} is already in use${by}\n` +
		`Stop that server first (Ctrl+C in its terminal${kill}), ` +
		'or use --port for laptop-only testing.'
	);
}

/** The room names and codes to type on the start page. */
export function roomCodes(database: string): { name: string; slug: string }[] {
	using db = new DatabaseSync(database, { readOnly: true });
	return db.prepare('SELECT name, slug FROM rooms ORDER BY name').all() as ReturnType<
		typeof roomCodes
	>;
}

/** `.env` first, then the shell's own variables, then the settings of this test server. */
export function serverEnv(
	database: string,
	port: number,
	dotenv: string,
	shell: NodeJS.ProcessEnv
): NodeJS.ProcessEnv {
	return {
		...parseEnv(dotenv),
		...shell,
		DB_PATH: database,
		LISTR_TS_HOST: '0.0.0.0',
		LISTR_TS_PORT: String(port),
		LISTR_TS_PROTOCOL_HEADER: 'X-Forwarded-Proto'
	};
}

const realPath = (file: string) => (existsSync(file) ? realpathSync(file) : path.resolve(file));

function printAddresses(database: string, port: number): void {
	console.log(`\nTest database: ${database}`);
	console.log('Rooms (Home: APP_PASSWORD; Cabin from --seed: cabin):');
	for (const { name, slug } of roomCodes(database))
		console.log(`  ${name}: room code ${slug}  http://localhost:${port}/room/${slug}`);
	console.log('\nOpen on the phone:');
	const https = serveHttpsUrls(tailscaleStatus(), port);
	for (const url of https) console.log(`  ${url}  (HTTPS, like production)`);
	if (!https.length) {
		console.log('  No Tailscale Serve HTTPS found; see docs/local-network-testing.md.');
		for (const url of phoneUrls(networkAddresses(), port)) console.log(`  ${url}`);
	}
	console.log(`On this laptop: http://localhost:${port}/`);
	console.log('Stop with Ctrl+C.\n');
}

/** Run the server until it stops. The terminal sends Ctrl+C to both processes. */
async function serve(env: NodeJS.ProcessEnv): Promise<number> {
	const server = spawn(process.execPath, ['--no-env-file', ENTRY], { env, stdio: 'inherit' });
	process.on('SIGINT', () => {});
	process.on('SIGTERM', () => server.kill('SIGTERM'));
	const [code] = await once(server, 'exit');
	return code ?? 0;
}

async function main(args: string[]): Promise<number> {
	const { values } = parseArgs({
		args,
		options: {
			port: { type: 'string', default: '8080' },
			db: { type: 'string', default: DEFAULT_DB },
			'skip-build': { type: 'boolean' },
			seed: { type: 'boolean' },
			fresh: { type: 'boolean' }
		}
	});
	const port = Number(values.port);
	if (!Number.isInteger(port) || port < 1 || port > 65_535) throw Error('Invalid --port');
	const database = realPath(values.db);
	if (database === realPath(path.join(ROOT, 'list.db')))
		throw Error("Use a separate test database, not the repository's list.db.");
	if (!(await portIsFree(port))) throw Error(portInUseMessage(port, portOwner(port)));

	if (!values['skip-build']) {
		console.log('Building the app (bun run build:ts)…');
		const build = [process.execPath, 'run', 'build:ts'] as const;
		const { status } = spawnSync(build[0], build.slice(1), { cwd: FRONTEND, stdio: 'inherit' });
		if (status !== 0) throw Error('bun run build:ts failed.');
	}
	if (!existsSync(ENTRY)) throw Error('No build found. Run without --skip-build.');
	const dotenv = path.join(ROOT, '.env');
	if (!existsSync(dotenv)) console.warn('No .env found. See docs/development.md#new-jj-workspace.');

	const env = serverEnv(
		database,
		port,
		existsSync(dotenv) ? readFileSync(dotenv, 'utf8') : '',
		process.env
	);
	mkdirSync(path.dirname(database), { recursive: true });
	if (values.fresh) for (const end of ['', '-wal', '-shm']) rmSync(database + end, { force: true });
	// Create a missing test database only. Never change the structure of an existing one.
	if (!existsSync(database)) createTestDatabase(database, env.APP_PASSWORD ?? '');
	if (values.seed) seedTestData(database);
	printAddresses(database, port);
	return serve(env);
}

if (import.meta.main) {
	try {
		process.exitCode = await main(process.argv.slice(2));
	} catch (error) {
		console.error(error instanceof Error ? error.message : error);
		process.exitCode = 1;
	}
}

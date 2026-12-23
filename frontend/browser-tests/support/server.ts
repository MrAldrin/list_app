/** Start the app as a separate process. The database and password are for tests only. */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { closeSync, existsSync, openSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { backup, DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

export const FRONTEND = fileURLToPath(new URL('../../', import.meta.url));
export const ENTRY = path.join(FRONTEND, 'build-ts', 'index.js');
export const CLIENT_ASSETS = path.join(FRONTEND, 'build-ts', 'client');
export const PASSWORD = 'browser-test-room-password';

const KEPT_TABLES = new Set(['sqlite_sequence', 'item_name_key_metadata']);
const START_TIMEOUT_MS = 30_000;
const STOP_TIMEOUT_MS = 10_000;

/** One database row, by position. Its shape follows from the SQL in the test. */
export type Row = ReturnType<typeof JSON.parse>[];

export async function freePort(): Promise<number> {
	const probe = createServer().listen(0, '127.0.0.1');
	await once(probe, 'listening');
	const address = probe.address();
	probe.close();
	await once(probe, 'close');
	if (address === null || typeof address === 'string') throw new Error('No free port');
	return address.port;
}

/** Correct for the plain names in these tests; the app's own rule covers all of Unicode. */
export function itemNameKey(name: string): string {
	return name.trim().toLowerCase();
}

/** A direct connection to a test database. Close it with `using`. */
export class TestDatabase {
	private readonly db: DatabaseSync;

	constructor(file: string, readOnly = false) {
		this.db = new DatabaseSync(file, { readOnly, timeout: 10_000 });
	}

	execute(sql: string, parameters: SQLInputValue[] = []): Row[] {
		const statement = this.db.prepare(sql);
		statement.setReturnArrays(true);
		return statement.all(...parameters) as unknown as Row[];
	}

	/** Add the SQL functions that the item triggers call. */
	registerItemNameKey(): void {
		const options = { deterministic: true };
		this.db.function('listr_normalize_item_name', options, (name) => String(name).trim());
		this.db.function('listr_item_name_key', options, (name) => itemNameKey(String(name)));
	}

	async copyTo(file: string): Promise<void> {
		await backup(this.db, file);
	}

	[Symbol.dispose](): void {
		this.db.close();
	}
}

/** One app server process, with its database and log in `directory`. */
export class TestServer {
	readonly password = PASSWORD;
	readonly url: string;
	readonly database: string;
	readonly logPath: string;
	readonly env: NodeJS.ProcessEnv;
	process: ChildProcess | null = null;
	private homeHash: string | null = null;

	constructor(
		readonly directory: string,
		readonly port: number,
		public entry = ENTRY
	) {
		this.database = path.join(directory, 'app-test.db');
		this.logPath = path.join(directory, 'server.log');
		this.url = `http://127.0.0.1:${port}`;
		this.env = {
			...process.env,
			DB_PATH: this.database,
			APP_PASSWORD: this.password,
			LISTR_TS_HOST: '127.0.0.1',
			LISTR_TS_PORT: String(port),
			LISTR_TS_ORIGIN: this.url,
			LISTR_TS_SHUTDOWN_TIMEOUT: '1',
			LISTR_TS_SOCKET_PATH: ''
		};
	}

	static async create(directory: string): Promise<TestServer> {
		return new TestServer(directory, await freePort());
	}

	get running(): boolean {
		return this.process !== null && this.process.exitCode === null && !this.process.signalCode;
	}

	/** Start the server and wait until `/healthz` answers; on failure, show the log. */
	async start(): Promise<void> {
		if (!existsSync(this.database)) this.createDatabase();
		const log = openSync(this.logPath, 'a');
		this.process = spawn('bun', ['--no-env-file', this.entry], {
			cwd: this.directory,
			env: this.env,
			stdio: ['ignore', log, log]
		});
		closeSync(log);
		if (await this.ready()) return;
		await this.stop();
		throw new Error(`Test app failed to start:\n${this.log()}`);
	}

	private createDatabase(): void {
		const script = path.join(FRONTEND, 'scripts/test-database.ts');
		execFileSync('bun', ['--no-env-file', script, '--browser'], {
			cwd: this.directory,
			env: this.env,
			stdio: 'pipe'
		});
	}

	private async ready(): Promise<boolean> {
		const deadline = performance.now() + START_TIMEOUT_MS;
		while (this.running && performance.now() < deadline) {
			try {
				const signal = AbortSignal.timeout(1_000);
				if ((await fetch(`${this.url}/healthz`, { signal })).ok) return true;
			} catch {
				// Not listening yet.
			}
			await sleep(50);
		}
		return false;
	}

	/** Stop the server. Use `graceful = false` to simulate an abrupt outage. */
	async stop(graceful = true): Promise<void> {
		const { process } = this;
		if (!process || !this.running) return;
		const exited = once(process, 'exit');
		process.kill(graceful ? 'SIGTERM' : 'SIGKILL');
		const force = setTimeout(() => process.kill('SIGKILL'), STOP_TIMEOUT_MS);
		await exited;
		clearTimeout(force);
	}

	async restart(): Promise<void> {
		await this.stop();
		await this.start();
	}

	/** Read-only, so that a check cannot change the app's data. */
	query(sql: string, parameters: SQLInputValue[] = []): Row[] {
		using db = new TestDatabase(this.database, true);
		return db.execute(sql, parameters);
	}

	get roomSlug(): string {
		return this.query("SELECT slug FROM rooms WHERE name = 'Home'")[0][0];
	}

	get roomUrl(): string {
		return `${this.url}/room/${this.roomSlug}`;
	}

	log(start = 0): string {
		if (!existsSync(this.logPath)) return '';
		return readFileSync(this.logPath).subarray(start).toString();
	}

	/**
	 * Empty the database and add a new Home room, as after a first start.
	 *
	 * The new room has a new slug, so nothing that the server remembers about an
	 * earlier test's room (live streams, failed sign-ins) fits it.
	 */
	resetData(): void {
		using db = new TestDatabase(this.database);
		db.execute('PRAGMA foreign_keys = OFF');
		this.homeHash ??= db.execute("SELECT password_hash FROM rooms WHERE name = 'Home'")[0][0];
		const tables = db
			.execute("SELECT name FROM sqlite_master WHERE type = 'table'")
			.map(([name]) => name)
			.filter((name) => !KEPT_TABLES.has(name));
		db.execute('BEGIN IMMEDIATE');
		// Twice: deleting lists and items writes rows to `deletions`.
		for (const table of [...tables, ...tables]) db.execute(`DELETE FROM "${table}"`);
		db.execute('INSERT INTO rooms (name, slug, password_hash) VALUES (?, ?, ?)', [
			'Home',
			`home-${randomBytes(3).toString('hex')}`,
			this.homeHash
		]);
		db.execute('COMMIT');
	}
}

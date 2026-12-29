import { hash } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	statSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
	deploy,
	olderBackups,
	parseBackup,
	picturesCommand,
	remoteCommand,
	saveCopy,
	savePictures,
	shipping,
	volume
} from './deploy-backup';

const account = '{"status":"ready","account":{}}';
const prod = {
	environment: 'production',
	project: 'test',
	volumes: [{ mountPath: '/data', id: 'v1' }]
};
const now = new Date('2026-09-29T12:00:00Z');
let folder: string, dir: string, source: string, output: string;
function snapshot(path: string) {
	const temp = mkdtempSync(join(folder, 'container-'));
	const cmd = remoteCommand(path);
	expect(cmd.slice(0, 3)).toEqual(['railway', 'ssh', '--']);
	try {
		return execFileSync(cmd[3], cmd.slice(4), {
			env: { ...process.env, TMPDIR: temp },
			encoding: 'utf8',
			stdio: 'pipe'
		});
	} finally {
		expect(readdirSync(temp)).toEqual([]);
	}
}

beforeEach(() => {
	vi.spyOn(console, 'log').mockImplementation(() => {});
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	folder = mkdtempSync(join(tmpdir(), 'backup-'));
	dir = join(folder, 'backups');
	source = join(folder, "room's list.db");
	const db = new DatabaseSync(source);
	db.exec("CREATE TABLE rooms(name TEXT); INSERT INTO rooms VALUES ('Home')");
	db.close();
	const data = readFileSync(source);
	output = `Welcome\r\nBACKUP_RESULT ${JSON.stringify({ size: data.length, sha256: hash('sha256', data) })}\r\nBACKUP_DATA_BEGIN\r\n${data.toString('base64')}\r\nBACKUP_DATA_END\r\n`;
});
afterEach(() => {
	vi.restoreAllMocks();
	rmSync(folder, { recursive: true, force: true });
});

it('streams a verified SQLite snapshot and leaves the volume alone', () => {
	const before = readdirSync(folder);
	const copy = parseBackup(snapshot(source));
	expect(readdirSync(folder).filter((name) => !name.startsWith('container-'))).toEqual(before);
	const path = join(folder, 'copy.db');
	saveCopy(path, copy);
	const db = new DatabaseSync(path, { readOnly: true });
	expect(db.prepare('SELECT name FROM rooms').all()).toEqual([{ name: 'Home' }]);
	db.close();
});
it('includes committed WAL pages but not uncommitted writes', () => {
	const db = new DatabaseSync(source);
	try {
		db.exec(
			"PRAGMA journal_mode=WAL; INSERT INTO rooms VALUES ('Cabin'); BEGIN; DELETE FROM rooms"
		);
		const path = join(folder, 'copy.db');
		saveCopy(path, parseBackup(snapshot(source)));
		const copy = new DatabaseSync(path, { readOnly: true });
		expect(copy.prepare('SELECT name FROM rooms ORDER BY name').all()).toEqual([
			{ name: 'Cabin' },
			{ name: 'Home' }
		]);
		copy.close();
	} finally {
		db.close();
	}
});
it('downloads only new picture files, checks them and reports missing ones', () => {
	const jpeg = Buffer.from('picture bytes');
	const [saved, gone] = [
		'11111111-1111-4111-8111-111111111111',
		'22222222-2222-4222-8222-222222222222'
	];
	const db = new DatabaseSync(source);
	db.exec('CREATE TABLE item_pictures(id INTEGER PRIMARY KEY, uid, size, sha256)');
	for (const uid of [saved, gone])
		db.prepare('INSERT INTO item_pictures(uid,size,sha256) VALUES (?,?,?)').run(
			uid,
			15_000_000,
			hash('sha256', jpeg)
		);
	db.close();
	const remote = source.replace(/\.db$/, '') + '-pictures/items';
	mkdirSync(remote, { recursive: true });
	writeFileSync(join(remote, `${saved}.jpg`), jpeg);

	const pictures = saveCopy(join(folder, 'copy.db'), parseBackup(snapshot(source)));
	expect(pictures.map(({ uid }) => uid)).toEqual([saved, gone]);
	const run = vi.fn((cmd: string[]) => execFileSync(cmd[3], cmd.slice(4), { encoding: 'utf8' }));
	const target = join(folder, 'pictures');
	expect(savePictures(target, pictures, run, source)).toEqual([gone]);
	// 30 MB does not fit in one batch.
	expect(run).toHaveBeenCalledTimes(2);
	expect(readdirSync(target)).toEqual([`${saved}.jpg`]);
	expect(readFileSync(join(target, `${saved}.jpg`))).toEqual(jpeg);
	expect(statSync(join(target, `${saved}.jpg`)).mode & 0o777).toBe(0o600);
	run.mockClear();
	savePictures(target, pictures, run, source);
	expect(run).toHaveBeenCalledTimes(1);

	const many = Array.from({ length: 201 }, () => ({
		...pictures[0],
		uid: crypto.randomUUID(),
		size: 1
	}));
	run.mockClear();
	expect(savePictures(target, many, run, source)).toHaveLength(201);
	expect(run).toHaveBeenCalledTimes(2);

	const other = join(folder, 'other');
	const wrong = [{ ...pictures[0], sha256: 'bad' }];
	expect(() => savePictures(other, wrong, run, source)).toThrow(/Checksum/);
	expect(() => savePictures(other, pictures, () => 'closed')).toThrow(/incomplete/);
	expect(() => savePictures(other, pictures, () => 'PICTURES_END')).toThrow(/no answer/);
	expect(() => picturesCommand([{ ...pictures[0], uid: "'; rm -rf /" }])).toThrow(/Invalid/);
	expect(readdirSync(other)).toEqual([]);
});
it('refuses missing sources without creating them', () => {
	const path = join(folder, 'missing.db');
	expect(() => snapshot(path)).toThrow(/ENOENT/);
	expect(existsSync(path)).toBe(false);
});
it('rejects foreign key failures remotely and locally', () => {
	const db = new DatabaseSync(source);
	db.exec(
		'PRAGMA foreign_keys=off; CREATE TABLE parent(id INTEGER PRIMARY KEY); CREATE TABLE child(p REFERENCES parent(id)); INSERT INTO child VALUES (99)'
	);
	db.close();
	expect(() => snapshot(source)).toThrow(/foreign key/);
	const data = readFileSync(source);
	expect(() =>
		saveCopy(join(folder, 'copy.db'), { data, size: data.length, sha256: hash('sha256', data) })
	).toThrow(/Local check/);
});
it('accepts only one active production volume at /data', () => {
	expect(volume(JSON.stringify(prod))).toEqual({ project: 'test', id: 'v1' });
	for (const patch of [
		{ environment: 'staging' },
		{ volumes: [] },
		{ volumes: [{ ...prod.volumes[0], deletedAt: 'yesterday' }] },
		{ volumes: [...prod.volumes, ...prod.volumes] }
	])
		expect(() => volume(JSON.stringify({ ...prod, ...patch }))).toThrow();
});
it('accepts terminal line endings and rejects missing or damaged data', () => {
	expect(parseBackup(output).data).toEqual(readFileSync(source));
	expect(() => parseBackup('closed')).toThrow(/no result/);
	expect(() => parseBackup(account)).toThrow(/did not reach/);
	for (const damaged of [
		output.replace('BACKUP_DATA_END', ''),
		output.replace('BACKUP_DATA_BEGIN', ''),
		output.replace('BEGIN\r\n', 'BEGIN\r\n!')
	])
		expect(() => parseBackup(damaged)).toThrow(/missing or incomplete/);
});
it('refuses overwrite and keeps suspect copies separate', () => {
	const copy = parseBackup(output);
	expect(() => saveCopy(source, copy)).toThrow(/EEXIST/);
	expect(readFileSync(source)).toEqual(copy.data);
	for (const [name, patch] of [
		['Checksum', { sha256: 'bad' }],
		['Size', { size: 1 }]
	] as const) {
		const path = join(folder, name);
		expect(() => saveCopy(path, { ...copy, ...patch })).toThrow(name);
		expect(readFileSync(path + '.unverified')).toEqual(copy.data);
	}
});

function fake() {
	const calls: string[][] = [];
	const wait = vi.fn();
	const ask = vi.fn<() => string | null>(() => 'y');
	const docs = vi.fn(() => void calls.push(['docs']));
	const state = { fail: '', sleep: 0, shipping: 'abc change', diff: '' };
	function run(cmd: string[]) {
		calls.push(cmd);
		if (cmd.includes(state.fail)) throw Error(state.fail);
		if (cmd[1] === 'volume') return JSON.stringify(prod);
		if (cmd[1] === 'ssh') return state.sleep-- > 0 ? account : output;
		if (cmd[1] === 'log' && cmd[4].includes('main..')) return state.shipping;
		if (cmd[1] === 'diff') return state.diff;
		return '';
	}
	return {
		calls,
		ask,
		wait,
		state,
		docs,
		start: (...args: string[]) => deploy(args, { dir, run, wait, ask, now, docs }),
		names: () => calls.map(([a, b]) => (['jj', 'railway'].includes(a) ? b : a))
	};
}
const rev = ['--rev', 'feature'];
it('backup-only wakes, downloads and verifies without checks or push', () => {
	const f = fake();
	expect(f.start('--backup-only')).toBe(0);
	expect(f.names()).toEqual(['volume', 'curl', 'ssh']);
	expect(f.calls[1].at(-1)).toBe('https://listapp-production-d627.up.railway.app/');
	const [name] = readdirSync(dir);
	expect(name).toMatch(/^list-deploy-20260929T120000Z-[a-f0-9]{8}\.db$/);
	const path = join(dir, name);
	expect(readFileSync(path)).toEqual(readFileSync(source));
	expect(statSync(path).mode & 0o777).toBe(0o600);
	expect(statSync(dir).mode & 0o777).toBe(0o700);
});
it('checks ancestry, tree and quality before backup, and again checks the tree before push', () => {
	const f = fake();
	f.state.diff = 'M notes.md\nA docs/new.md';
	expect(f.start(...rev)).toBe(0);
	expect(f.names()).toEqual([
		'log',
		'log',
		'diff',
		'bun',
		'bun',
		'bun',
		'bun',
		'volume',
		'curl',
		'ssh',
		'log',
		'log',
		'diff',
		'bookmark',
		'git',
		'docs'
	]);
	expect(f.calls.slice(3, 7)).toEqual(
		['lint', 'test:lint', 'check', 'test:coverage'].map((name) => [
			...['bun', 'run', '--cwd', 'frontend'],
			name
		])
	);
	expect(f.calls.slice(-3, -1)).toEqual([
		['jj', 'bookmark', 'set', 'main', '-r', 'feature'],
		['jj', 'git', 'push', '-b', 'main']
	]);
});
it.each(['lint', 'test:lint', 'test:coverage', 'curl'])(
	'stops immediately on %s failure',
	(fail) => {
		const f = fake();
		f.state.fail = fail;
		expect(() => f.start(...rev)).toThrow(
			fail === 'curl' ? /Could not wake/ : /Nothing was backed up/
		);
		expect(f.calls.at(-1)).toContain(fail);
		expect(f.names()).not.toContain('ssh');
		expect(f.names()).not.toContain('bookmark');
	}
);
it('quarantines checksum mismatch before push', () => {
	const f = fake();
	output = output.replace('"sha256":"', '"sha256":"0');
	expect(() => f.start(...rev)).toThrow(/Checksum/);
	expect(f.names().at(-1)).toBe('ssh');
	expect(readdirSync(dir)).toEqual([expect.stringMatching(/\.db\.unverified$/)]);
});
it('retries only a sleeping app, twice', () => {
	const f = fake();
	f.state.sleep = 2;
	expect(f.start('--backup-only')).toBe(0);
	expect(f.wait.mock.calls).toEqual([[5], [5]]);
	expect(f.names()).toEqual(['volume', 'curl', 'ssh', 'ssh', 'ssh']);
	const g = fake();
	g.state.sleep = 3;
	expect(() => g.start(...rev)).toThrow(/did not reach/);
	expect(g.wait).toHaveBeenCalledTimes(2);
	expect(g.names().slice(-3)).toEqual(['ssh', 'ssh', 'ssh']);
	expect(readdirSync(dir)).toHaveLength(1);
});
it('requires an unambiguous mode and valid --browser use', () => {
	for (const args of [[], ['--backup-only', '--browser'], [...rev, '--backup-only'], ['--rev']]) {
		const f = fake();
		expect(() => f.start(...args)).toThrow();
		expect(f.calls).toEqual([]);
	}
});
it('has an explicit emergency bypass and a locked Chromium option', () => {
	const f = fake();
	f.state.fail = 'test:coverage';
	expect(f.start(...rev, '--skip-checks')).toBe(0);
	expect(f.names()).not.toContain('bun');
	expect(f.names().slice(-2)).toEqual(['git', 'docs']);
	expect(console.warn).toHaveBeenCalled();
	const g = fake();
	g.start(...rev, '--browser');
	expect(g.calls[g.names().indexOf('volume') - 1]).toEqual([
		'bun',
		'--no-env-file',
		'frontend/scripts/test-tier.ts',
		'browser'
	]);
});
it('stops before checks with nothing to ship or a different tree', () => {
	const f = fake();
	f.state.shipping = '';
	expect(() => f.start(...rev)).toThrow(/Nothing to ship/);
	expect(f.names()).toEqual(['log']);
	const g = fake();
	g.state.diff = 'M src/code.ts';
	expect(() => g.start(...rev)).toThrow(/working copy differs/);
	expect(g.names()).toEqual(['log', 'log', 'diff']);
});
it('checks ancestry with a disposable jj repository', () => {
	const run = ([command, ...args]: string[]) =>
		execFileSync(command, ['--no-pager', ...args], {
			cwd: folder,
			env: { ...process.env, JJ_USER: 'Test', JJ_EMAIL: 'test@example.com' },
			encoding: 'utf8',
			stdio: 'pipe'
		});
	run(['jj', 'git', 'init', '--quiet']);
	run(['jj', 'describe', '-m', 'base']);
	run(['jj', 'bookmark', 'set', 'main', '-r', '@']);
	run(['jj', 'new', '-m', 'feature']);
	expect(shipping(run, '@')).toContain('feature');
	run(['jj', 'new', 'main', '-m', 'sideways']);
	run(['jj', 'bookmark', 'set', 'main', '-r', '@']);
	expect(() => shipping(run, 'description(substring:feature)')).toThrow(/not an ancestor/);
});
it.each(['n', '', null, 'y', '--yes'])('cleanup and push require consent (%s)', (answer) => {
	mkdirSync(dir);
	const names = [
		'list-manual-20260101T000000Z-a.db',
		'list-manual-20260102T000000Z-b.db',
		'list-notes.db'
	];
	for (const name of names) writeFileSync(join(dir, name), '');
	const f = fake();
	f.ask.mockReturnValue(answer);
	const yes = answer === 'y' || answer === '--yes';
	expect(f.start(...rev, ...(answer === '--yes' ? ['--yes'] : []))).toBe(yes ? 0 : 1);
	expect(f.names().includes('git')).toBe(yes);
	expect(f.docs).toHaveBeenCalledTimes(yes ? 1 : 0);
	expect(olderBackups(dir)).toEqual(yes ? [] : [join(dir, names[0])]);
	expect(existsSync(join(dir, names[1]))).toBe(true);
	expect(existsSync(join(dir, names[2]))).toBe(true);
	expect(f.ask).toHaveBeenCalledTimes(answer === '--yes' ? 0 : 2);
	if (answer === '--yes') {
		expect(console.log).toHaveBeenCalledWith('Delete these? [y/N] y');
		expect(console.log).toHaveBeenCalledWith('Move main to feature and push? [y/N] y');
	}
});
it('publishes no docs when the push fails', () => {
	const f = fake();
	f.state.fail = 'push';
	expect(() => f.start(...rev)).toThrow('push');
	expect(f.docs).not.toHaveBeenCalled();
});

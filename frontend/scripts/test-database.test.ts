import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { trimText } from '../src/lib/trim-text';
import { migrate as migrateBun } from '../src/lib/server/database';
import { itemNameKey } from '../src/lib/server/op-name-keys';
import { Database } from '../src/lib/test-support/node-sqlite';

// The tests run under Node with a stand-in for Bun's database class.
const migrate = migrateBun as unknown as (db: Database, steps?: string[]) => number;

let dir: string;
let path: string;
function create(filename: string, password = 'test-only') {
	return spawnSync(
		'bun',
		['--no-env-file', join(process.cwd(), 'scripts/test-database.ts'), '--browser'],
		{
			cwd: dir,
			env: { ...process.env, DB_PATH: filename, APP_PASSWORD: password },
			encoding: 'utf8'
		}
	);
}
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), 'listr-schema-'));
	path = join(dir, 'test.db');
	const result = create(path);
	expect(result.status, result.stderr).toBe(0);
});
/** A database as it was before every migration. */
function baseline() {
	const db = new Database(join(dir, 'baseline.db'), { create: true });
	db.exec(readFileSync('scripts/schema.sql', 'utf8'));
	db.exec("INSERT INTO rooms(name,slug,password_hash) VALUES ('Home','home','x')");
	return db;
}
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it('requires a new absolute destination and a usable Home password', () => {
	const original = readFileSync(path);
	expect(create(path).stderr).toContain('EEXIST');
	expect(readFileSync(path).equals(original)).toBe(true);
	expect(create('relative.db').stderr).toContain('absolute DB_PATH');
	expect(create(join(dir, 'blank.db'), ' ').stderr).toContain('APP_PASSWORD');
	expect(create(join(dir, 'long.db'), '😀'.repeat(19)).stderr).toContain('72 bytes');
});

it('seeds just Home with the supported schema and Unicode version', () => {
	using db = new DatabaseSync(path, { readOnly: true });
	expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: 19 });
	expect(db.prepare('SELECT * FROM item_name_key_metadata').all()).toEqual([
		{ singleton: 1, algorithm_version: 1, unicode_version: '15.1.0' }
	]);
	expect(db.prepare('SELECT name,slug,change_seq,authorization_version FROM rooms').all()).toEqual([
		{
			name: 'Home',
			slug: expect.stringMatching(/^home-[0-9a-f]{6}$/),
			change_seq: 0,
			authorization_version: 1
		}
	]);
	expect(db.prepare('SELECT * FROM lists').all()).toEqual([]);
	expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
	expect(db.prepare('PRAGMA integrity_check').all()).toEqual([{ integrity_check: 'ok' }]);
});

it('is ready for the server, which refuses a newer or older database', () => {
	using db = new Database(path, { create: false });
	expect(migrate(db)).toBe(19);
	db.run('PRAGMA user_version = 20');
	expect(() => migrate(db)).toThrow('version 20 is not supported');
	db.run('PRAGMA user_version = 17');
	expect(() => migrate(db)).toThrow('version 17 is not supported');
	expect(db.isTransaction).toBe(false);
});

it('applies each missing migration once and keeps the data', () => {
	using db = baseline();
	const color = "ALTER TABLE rooms ADD COLUMN color TEXT; UPDATE rooms SET color='blue'";
	const rename = "UPDATE rooms SET color=color||'!'";
	const rooms = () => db.prepare('SELECT name,color FROM rooms').all();
	expect(migrate(db, [color])).toBe(19);
	expect(rooms()).toEqual([{ name: 'Home', color: 'blue' }]);
	expect(migrate(db, [color, rename])).toBe(20);
	expect(migrate(db, [color, rename])).toBe(20);
	expect(rooms()).toEqual([{ name: 'Home', color: 'blue!' }]);
	expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: 20 });
});

it('adds pictures to a database that already has items', () => {
	using db = baseline();
	db.function('listr_normalize_item_name', (name) => trimText(String(name)));
	db.function('listr_item_name_key', (name) => itemNameKey(String(name)));
	db.exec(`INSERT INTO lists(name,slug,room_id,share_token) SELECT 'Shopping','shopping',id,'test' FROM rooms;
	INSERT INTO items(name,name_key,list_id,done) SELECT 'Bread','bread',id,0 FROM lists;`);
	const items = () => db.prepare('SELECT * FROM items').all() as { changed_seq: number }[];
	const [before] = items();
	expect(migrate(db)).toBe(19);
	expect(items()).toEqual([before]);
	db.run('PRAGMA foreign_keys = ON');
	db.exec(
		`INSERT INTO item_pictures(uid,list_id,item_id,size,sha256) SELECT 'a',list_id,id,1,'x' FROM items`
	);
	expect(items()[0].changed_seq).toBe(before.changed_seq + 1);
	db.exec('DELETE FROM items');
	expect(db.prepare('SELECT uid,item_id,detached_at FROM item_pictures').all()).toEqual([
		{ uid: 'a', item_id: null, detached_at: expect.stringMatching(/^2/) }
	]);
	db.exec('DELETE FROM lists');
	expect(db.prepare('SELECT * FROM item_pictures').all()).toEqual([]);
});

it.each([
	['a later migration has an error', 'UPDATE missing SET x=1', /no such table/],
	[
		'a migration breaks a link between tables',
		"INSERT INTO room_access_tokens(token_hash,room_id,authorization_version) VALUES ('x',999,1)",
		/broke a link/
	]
])('changes nothing if %s', (_, sql, message) => {
	using db = baseline();
	expect(() => migrate(db, ['CREATE TABLE extra(x)', sql])).toThrow(message);
	expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: 18 });
	expect(db.prepare("SELECT name FROM sqlite_master WHERE name='extra'").all()).toEqual([]);
	expect(db.prepare('SELECT * FROM room_access_tokens').all()).toEqual([]);
});

it('rejects invalid direct writes without advancing the change feed or reusing item IDs', () => {
	using db = new DatabaseSync(path);
	db.function('listr_normalize_item_name', (name) => trimText(String(name)));
	db.function('listr_item_name_key', (name) => itemNameKey(String(name)));
	db.exec(`INSERT INTO lists(name,slug,room_id,share_token) SELECT 'Shopping','shopping',id,'test' FROM rooms;
	INSERT INTO items(name,name_key,list_id,done) SELECT 'Bread','bread',id,0 FROM lists;`);
	const seq = db.prepare('SELECT change_seq FROM rooms');
	const before = seq.get();
	for (const value of [
		"name='\u0085Bread'",
		"name_key='wrong'",
		"description='x'||printf('%01000d',1)",
		'done=2',
		"completed_at='2026-01-01'",
		'quantity=0',
		'add_count=0',
		"active_tags='{}'",
		"date='yesterday'",
		"due_time='09:00'"
	]) {
		expect(() => db.exec('UPDATE items SET ' + value), value).toThrow(/items:/);
	}
	for (const value of [
		'hide_done_age_days=0',
		'hide_done_recent_count=0',
		"tag_mode='unknown'",
		"name=' '"
	]) {
		expect(() => db.exec('UPDATE lists SET ' + value), value).toThrow(
			value.startsWith('hide_done_') ? /visibility counters must be 1 to 100000/ : /lists:/
		);
	}
	expect(seq.get()).toEqual(before);
	const original = db.prepare('SELECT id FROM items').get();
	db.exec(
		`DELETE FROM items; INSERT INTO items(name,name_key,list_id,done) SELECT 'Bread','bread',id,0 FROM lists;`
	);
	expect(db.prepare('SELECT id FROM items').get()).not.toEqual(original);
});

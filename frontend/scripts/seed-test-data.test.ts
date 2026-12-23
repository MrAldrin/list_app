import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { dueDate, SAMPLE_DATA } from './seed-test-data';

let dir: string;
let db: DatabaseSync;
let today: Date;

function seed() {
	const result = spawnSync('bun', ['--no-env-file', 'scripts/seed-test-data.ts'], {
		env: { ...process.env, DB_PATH: join(dir, 'seed.db'), APP_PASSWORD: 'seed-test' },
		encoding: 'utf8'
	});
	expect(result.status, result.stderr).toBe(0);
	return result.stdout;
}
const row = (sql: string, ...values: string[]) => db.prepare(sql).get(...values);
const count = (table: string) => row(`SELECT COUNT(*) AS n FROM ${table}`)?.n;
const item = (room: string, list: string, name: string) =>
	row(
		`SELECT i.* FROM items i JOIN lists l ON l.id=i.list_id JOIN rooms r ON r.id=l.room_id
		WHERE r.name=? AND l.name=? AND i.name=?`,
		room,
		list,
		name
	);
const list = (name: string) =>
	row(
		"SELECT l.* FROM lists l JOIN rooms r ON r.id=l.room_id WHERE r.name='Cabin' AND l.name=?",
		name
	);

beforeAll(() => {
	dir = mkdtempSync(join(tmpdir(), 'seed-'));
	today = new Date();
	expect(seed()).toContain('Added sample data');
	db = new DatabaseSync(join(dir, 'seed.db'));
});
afterAll(() => {
	db.close();
	rmSync(dir, { recursive: true, force: true });
});

it('adds every sample room, list and item once and resets the room codes on every run', () => {
	const lists = Object.values(SAMPLE_DATA).flatMap((room) => Object.values(room));
	const total = {
		rooms: 2,
		lists: lists.length,
		items: lists.flatMap(({ items }) => items).length
	};
	const counts = () => ({ rooms: count('rooms'), lists: count('lists'), items: count('items') });
	const codes = () => db.prepare('SELECT name,slug FROM rooms ORDER BY name').all();
	const expected = [
		{ name: 'Cabin', slug: 'cabin-test' },
		{ name: 'Home', slug: 'home-test' }
	];
	expect(counts()).toEqual(total);
	expect(codes()).toEqual(expected);

	db.exec("UPDATE rooms SET slug='cabin-123456' WHERE name='Cabin'");
	expect(seed()).toContain('there already');
	expect(counts()).toEqual(total);
	expect(codes()).toEqual(expected);
});

it('saves quantity, tags, checked state, add count, colors and list settings', () => {
	expect(item('Home', 'Groceries', 'milk')).toMatchObject({
		quantity: 2,
		active_tags: '["ICA"]',
		done: 0,
		completed_at: null
	});
	expect(item('Home', 'Groceries', 'bananas')).toMatchObject({
		done: 1,
		completed_at: expect.any(String)
	});
	expect(item('Cabin', 'Groceries', 'milk')).toMatchObject({ add_count: 9 });
	expect(list('Packing')).toMatchObject({ tag_mode: 'single' });
	expect(list('Cabin chores')).toMatchObject({ hide_done_mode: 'recent' });
	expect(JSON.parse(String(list('Groceries')?.tag_colors))).toEqual({ ICA: 2, Lidl: 0, Coop: 1 });
});

it('counts due dates from today', () => {
	expect(item('Cabin', 'Due dates', 'pay the electricity bill')?.date).toBe(dueDate(today, -5));
	expect(item('Cabin', 'Due dates', 'dentist appointment')?.date).toBe(dueDate(today, 0));
	expect(item('Cabin', 'Due dates', 'call the plumber')?.date).toBeNull();
	const late = new Date(2026, 10, 3, 23, 30);
	expect([-5, 0, 1, 28].map((days) => dueDate(late, days))).toEqual([
		'2026-10-29',
		'2026-11-03',
		'2026-11-04',
		'2026-12-01'
	]);
});

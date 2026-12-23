/**
 * Fill a test database with sample rooms, lists and items.
 *
 * `serve-local.ts --seed` uses this. `Home` (password APP_PASSWORD) and `Cabin`
 * (password `cabin`) get the fixed room codes `home-test` and `cabin-test` on every
 * run, so a browser that remembers them keeps working with a new test database.
 * The sample data is added once, while `Cabin` does not exist. Its dates count from
 * that day, so start with a new database on another day.
 */
import { Database } from 'bun:sqlite';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { itemNameKey } from '../src/lib/server/op-name-keys';
import { trimText } from '../src/lib/trim-text';
import { createTestDatabase } from './test-database';

export const SEED_ROOM = 'Cabin';
const SEED_ROOM_PASSWORD = 'cabin';

type Item = {
	name: string;
	quantity?: number;
	description?: string;
	tags?: string[];
	checked?: boolean;
	/** Days from today: negative is overdue. */
	dueInDays?: number;
	/** Shown as "Added 3 times"; usual items need 2 or more. */
	addCount?: number;
	/** For the "Added" sort. */
	addedHoursAgo?: number;
};
type SampleList = {
	tags?: string[];
	/** Tag name to color index, 0 to 6. */
	colors?: Record<string, number>;
	tagMode?: 'multi' | 'single';
	hideDone?: { mode: string; ageDays: number; recentCount: number };
	items: Item[];
};

const BIG_SHOP = [
	...['apples', 'avocados', 'bacon', 'basil', 'beans', 'broccoli', 'butter', 'carrots', 'cereal'],
	...['chicken', 'chocolate', 'cream', 'cucumber', 'dish soap', 'flour', 'garlic', 'ginger'],
	...['honey', 'ketchup', 'lemons', 'lettuce', 'mushrooms', 'mustard', 'noodles', 'olive oil'],
	...['onions', 'oranges', 'peanut butter', 'peppers', 'potatoes', 'rice', 'salmon', 'salt'],
	...['spinach', 'sugar', 'tea', 'toilet paper', 'tortillas', 'tuna', 'vinegar']
];

export const SAMPLE_DATA: Record<string, Record<string, SampleList>> = {
	Home: {
		Groceries: {
			tags: ['ICA', 'Lidl'],
			items: [
				{ name: 'milk', quantity: 2, tags: ['ICA'] },
				{ name: 'bread', description: 'Rye, sliced' },
				{ name: 'eggs', quantity: 12, tags: ['Lidl'] },
				{ name: 'cheese', tags: ['ICA'] },
				{ name: 'bananas', quantity: 6, checked: true },
				{ name: 'coffee', description: 'Dark roast', tags: ['Lidl'], checked: true }
			]
		},
		'Hardware store': {
			items: [
				{ name: 'light bulbs', quantity: 3, description: 'E27, warm white' },
				{ name: 'wood screws', description: '4x40 mm' },
				{ name: 'paint roller', checked: true }
			]
		},
		'Things to fix around the house before the summer holidays start': {
			items: [
				{ name: 'kitchen tap drips' },
				{ name: 'squeaky bedroom door' },
				{ name: 'replace the broken tile in the hallway' }
			]
		}
	},
	[SEED_ROOM]: {
		// Several tags per item, with colors, dates, add counts and checked items.
		Groceries: {
			tags: ['ICA', 'Lidl', 'Coop'],
			colors: { ICA: 2, Lidl: 0, Coop: 1 },
			items: [
				{ name: 'milk', quantity: 2, tags: ['ICA'], dueInDays: 0, addCount: 9 },
				{ name: 'bread', description: 'Rye, sliced', dueInDays: 1, addCount: 6 },
				{ name: 'eggs', quantity: 12, tags: ['Lidl'], addCount: 4, addedHoursAgo: 30 },
				{ name: 'cheese', tags: ['ICA', 'Coop'], dueInDays: -2, addedHoursAgo: 60 },
				{ name: 'tomatoes', quantity: 4, tags: ['Coop'], addedHoursAgo: 5 },
				{ name: 'yoghurt', tags: ['ICA'], dueInDays: 4, addedHoursAgo: 12 },
				{ name: 'pasta', quantity: 2, addedHoursAgo: 90 },
				{ name: 'butter', tags: ['ICA'], checked: true, addCount: 7 },
				{ name: 'coffee', description: 'Dark roast', tags: ['Lidl'], checked: true, addCount: 5 },
				{ name: 'bananas', quantity: 6, checked: true, addCount: 3, addedHoursAgo: 48 },
				{ name: 'oat milk', checked: true, addCount: 2, addedHoursAgo: 72 }
			]
		},
		// Every kind of due date, for the reminders.
		'Due dates': {
			items: [
				{ name: 'pay the electricity bill', dueInDays: -5 },
				{ name: 'return library books', dueInDays: -1 },
				{ name: 'dentist appointment', description: '10:30', dueInDays: 0 },
				{ name: 'buy a birthday gift', dueInDays: 1 },
				{ name: 'renew passport', dueInDays: 3 },
				{ name: 'book a car service', dueInDays: 10 },
				{ name: 'call the plumber' },
				{ name: 'old overdue task (checked)', checked: true, dueInDays: -3 }
			]
		},
		// One tag per item, with colors.
		Packing: {
			tags: ['Clothes', 'Gear', 'Food'],
			colors: { Clothes: 4, Gear: 5, Food: 3 },
			tagMode: 'single',
			items: [
				{ name: 'rain jacket', tags: ['Clothes'] },
				{ name: 'wool socks', quantity: 4, tags: ['Clothes'] },
				{ name: 'headlamp', description: 'Check the batteries', tags: ['Gear'], dueInDays: 1 },
				{ name: 'trail mix', quantity: 3, tags: ['Food'] },
				{ name: 'map' },
				{ name: 'sleeping bag', quantity: 2, tags: ['Gear'], checked: true }
			]
		},
		// Hides checked items except the two most recent.
		'Cabin chores': {
			hideDone: { mode: 'recent', ageDays: 30, recentCount: 2 },
			items: [
				{ name: 'chop firewood', dueInDays: 0 },
				{ name: 'empty the water tank', description: 'Before leaving' },
				{ name: 'sweep the porch', checked: true },
				{ name: 'clean the stove', checked: true },
				{ name: 'fix the gate', checked: true }
			]
		},
		// Long enough to scroll, with varied counts and add times for every sort.
		'Big shop': {
			items: BIG_SHOP.map((name, index) => ({
				name,
				quantity: index % 3 === 0 ? (index % 4) + 1 : undefined,
				checked: index % 5 === 4,
				addCount: ((index * 7) % 11) + 1,
				addedHoursAgo: (index * 13) % 200,
				dueInDays: index === 7 ? 5 : undefined
			}))
		},
		'Empty list': { items: [] }
	}
};

/** The calendar date on this computer, some days from `now`, as YYYY-MM-DD. */
export function dueDate(now: Date, days: number): string {
	const date = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate() + days));
	return date.toISOString().slice(0, 10);
}

function addSamples(db: Database, now: Date) {
	const room = db.query<{ id: number }, [string]>('SELECT id FROM rooms WHERE name=?');
	const hash = Bun.password.hashSync(SEED_ROOM_PASSWORD, { algorithm: 'bcrypt', cost: 12 });
	db.run('INSERT INTO rooms(name,slug,password_hash) VALUES (?,?,?)', [
		SEED_ROOM,
		'cabin-test',
		hash
	]);
	for (const [roomName, lists] of Object.entries(SAMPLE_DATA)) {
		const roomId = room.get(roomName)?.id;
		if (!roomId) throw Error(`Missing room: ${roomName}`);
		for (const [name, { tags = [], colors = {}, tagMode = 'multi', ...list }] of Object.entries(
			lists
		)) {
			const hide = list.hideDone ?? { mode: 'off', ageDays: 7, recentCount: 10 };
			const { lastInsertRowid } = db.run(
				`INSERT INTO lists(room_id,name,slug,share_token,list_tags,tag_colors,tag_mode,
				hide_done_mode,hide_done_age_days,hide_done_recent_count) VALUES (?,?,?,?,?,?,?,?,?,?)`,
				[
					roomId,
					name,
					randomUUID(),
					randomBytes(32).toString('base64url'),
					JSON.stringify(tags),
					JSON.stringify(colors),
					tagMode,
					hide.mode,
					hide.ageDays,
					hide.recentCount
				]
			);
			for (const item of list.items) {
				const due = item.dueInDays === undefined ? null : dueDate(now, item.dueInDays);
				db.run(
					`INSERT INTO items(list_id,name_key,name,description,quantity,done,active_tags,date,
					add_count,added_at,completed_at,due_cycle,due_cycle_started_at)
					VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
					[
						lastInsertRowid,
						itemNameKey(item.name),
						item.name,
						item.description ?? '',
						item.quantity ?? 1,
						Number(item.checked ?? false),
						JSON.stringify(item.tags ?? []),
						due,
						item.addCount ?? 1,
						new Date(now.getTime() - (item.addedHoursAgo ?? 0) * 3_600_000).toISOString(),
						item.checked ? now.toISOString() : null,
						due && randomUUID(),
						due && now.toISOString()
					]
				);
			}
		}
	}
}

/** Returns false if the sample data was there already. */
export function seedTestData(path: string, now = new Date()): boolean {
	using db = new Database(path, { create: false });
	db.function('listr_normalize_item_name', (name: string) => trimText(name));
	db.function('listr_item_name_key', (name: string) => itemNameKey(name));
	db.run('PRAGMA foreign_keys = ON');
	return db.transaction(() => {
		const exists = !!db.query('SELECT 1 FROM rooms WHERE name=?').get(SEED_ROOM);
		if (!exists) addSamples(db, now);
		db.run("UPDATE rooms SET slug='home-test' WHERE name='Home' AND slug!='home-test'");
		db.run("UPDATE rooms SET slug='cabin-test' WHERE name='Cabin' AND slug!='cabin-test'");
		return !exists;
	})();
}

if (import.meta.main) {
	const path = process.env.DB_PATH;
	if (!path || !isAbsolute(path)) throw Error('Expected an absolute DB_PATH');
	if (!existsSync(path)) createTestDatabase(path, process.env.APP_PASSWORD ?? '');
	console.log(
		seedTestData(path)
			? `Added sample data. ${SEED_ROOM} password: ${SEED_ROOM_PASSWORD}`
			: 'Sample data is there already; room codes checked.'
	);
}

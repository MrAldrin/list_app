// Development only. Never imported by the server; no migrations or implicit path.
import { Database } from 'bun:sqlite';
import { randomBytes, randomUUID } from 'node:crypto';
import { closeSync, openSync, readFileSync, unlinkSync } from 'node:fs';
import { isAbsolute } from 'node:path';

const schema = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');

export function createTestDatabase(path: string, password: string, cost = 12) {
	if (!isAbsolute(path) || !password.trim())
		throw Error('Set an absolute DB_PATH and APP_PASSWORD');
	if (Buffer.byteLength(password) > 72) throw Error('Home password exceeds 72 bytes');
	const hash = Bun.password.hashSync(password, { algorithm: 'bcrypt', cost });
	closeSync(openSync(path, 'wx', 0o600));
	try {
		using db = new Database(path, { create: false });
		// One durable commit, not a separate disk flush for each schema object.
		db.transaction(() => {
			db.exec(schema);
			db.run("INSERT INTO rooms(name,slug,password_hash) VALUES ('Home',?,?)", [
				`home-${randomBytes(3).toString('hex')}`,
				hash
			]);
		})();
	} catch (error) {
		unlinkSync(path);
		throw error;
	}
}

type SampleList = {
	room: string;
	name: string;
	tags: string;
	colors: string;
	mode: string;
	visibility: [string, number, number];
	items: [string, string, number, number, string, string | null, number, string][];
};

async function seed(path: string, lists: SampleList[]) {
	// The Unicode tables are needed for sample items, never for a fresh Home room.
	const { itemNameKey } = await import('../src/lib/server/op-name-keys');
	const { trimItemName } = await import('../src/lib/data/overlay');
	using db = new Database(path, { create: false });
	db.function('listr_normalize_item_name', (name: string) => trimItemName(name));
	db.function('listr_item_name_key', (name: string) => itemNameKey(name));
	db.run('PRAGMA foreign_keys = ON');
	const room = db.query<{ id: number }, [string]>('SELECT id FROM rooms WHERE name=?');

	return db.transaction(() => {
		const exists = !!room.get('Cabin');
		if (!exists) {
			const hash = Bun.password.hashSync('cabin', { algorithm: 'bcrypt', cost: 12 });
			db.run("INSERT INTO rooms(name,slug,password_hash) VALUES ('Cabin','cabin-test',?)", [hash]);
			for (const list of lists) {
				const roomId = room.get(list.room)?.id;
				if (!roomId) throw Error(`Missing room: ${list.room}`);
				const { lastInsertRowid } = db.run(
					`INSERT INTO lists(room_id,name,slug,share_token,list_tags,tag_colors,tag_mode,
					hide_done_mode,hide_done_age_days,hide_done_recent_count) VALUES (?,?,?,?,?,?,?,?,?,?)`,
					[
						roomId,
						list.name,
						randomUUID(),
						randomBytes(32).toString('base64url'),
						list.tags,
						list.colors,
						list.mode,
						...list.visibility
					]
				);
				for (const item of list.items) {
					db.run(
						`INSERT INTO items(list_id,name_key,name,description,quantity,done,active_tags,date,add_count,added_at,
						completed_at,due_cycle,due_cycle_started_at) VALUES (?,?,?,?,?,?,?,?,?,?,CASE WHEN ? THEN strftime('%Y-%m-%dT%H:%M:%fZ','now') END,?,?)`,
						[
							lastInsertRowid,
							itemNameKey(item[0]),
							...item,
							item[3],
							item[5] ? randomUUID() : null,
							item[5] ? new Date().toISOString() : null
						]
					);
				}
			}
		}
		db.run("UPDATE rooms SET slug='home-test' WHERE name='Home' AND slug!='home-test'");
		db.run("UPDATE rooms SET slug='cabin-test' WHERE name='Cabin' AND slug!='cabin-test'");
		return !exists;
	})();
}

if (import.meta.main) {
	const path = process.env.DB_PATH;
	if (!path || !isAbsolute(path)) throw Error('Expected an absolute DB_PATH');
	if (process.argv[2] === '--seed') {
		console.log(await seed(path, JSON.parse(await Bun.stdin.text())));
	} else {
		createTestDatabase(
			path,
			process.env.APP_PASSWORD ?? '',
			process.argv[2] === '--browser' ? 4 : 12
		);
	}
}

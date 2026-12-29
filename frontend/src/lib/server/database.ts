import type { Database } from 'bun:sqlite';
import { trimText } from '#lib/trim-text.ts';
import { itemNameKey } from './op-name-keys';

/** The version that scripts/schema.sql creates. Every later change is a migration. */
const BASELINE = 18;

/**
 * One SQL text per version: the first moves a database from 18 to 19, and so on.
 * Only append. Never edit or remove a migration that has been deployed.
 * Rules and an example: docs/deployment.md#schema-migrations.
 */
const migrations: readonly string[] = [
	// 19: pictures on items. The files are beside the database (pictures.ts).
	`
	CREATE TABLE item_pictures (
		id INTEGER PRIMARY KEY,
		uid TEXT NOT NULL UNIQUE,
		list_id INTEGER NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
		-- NULL after the item was deleted, so that Undo can attach the picture again.
		item_id INTEGER REFERENCES items(id) ON DELETE SET NULL,
		size INTEGER NOT NULL CHECK (size > 0),
		sha256 TEXT NOT NULL,
		detached_at TEXT
	);
	CREATE INDEX idx_item_pictures_item_id ON item_pictures(item_id);
	CREATE INDEX idx_item_pictures_list_id ON item_pictures(list_id);

	CREATE TRIGGER items_detach_pictures BEFORE DELETE ON items BEGIN
		UPDATE item_pictures
		SET item_id = NULL, detached_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
		WHERE item_id = OLD.id;
	END;

	-- A picture change counts as a change of its item: this fires items_track_update.
	CREATE TRIGGER item_pictures_track_insert AFTER INSERT ON item_pictures BEGIN
		UPDATE items SET changed_seq = changed_seq WHERE id = NEW.item_id;
	END;
	CREATE TRIGGER item_pictures_track_update AFTER UPDATE OF item_id ON item_pictures BEGIN
		UPDATE items SET changed_seq = changed_seq WHERE id = NEW.item_id;
	END;
	CREATE TRIGGER item_pictures_track_delete AFTER DELETE ON item_pictures BEGIN
		UPDATE items SET changed_seq = changed_seq WHERE id = OLD.item_id;
	END;

	-- Saved pictures of links in notes. size is NULL when the link gave no picture.
	CREATE TABLE link_pictures (
		url TEXT PRIMARY KEY,
		size INTEGER,
		checked_at TEXT NOT NULL
	);
	`
];

/** The SQL functions that the triggers call. A migration that writes items needs them too. */
export function addSqlFunctions(db: Database) {
	db.function('listr_normalize_item_name', { deterministic: true }, (value: unknown) =>
		typeof value === 'string' ? trimText(value) : null
	);
	db.function('listr_item_name_key', { deterministic: true }, (value: unknown) =>
		typeof value === 'string' ? itemNameKey(value) : ''
	);
}

function version(db: Database) {
	const [row] = db.query('PRAGMA user_version').all() as { user_version: number }[];
	return row.user_version;
}

/** Applies all missing migrations, or none of them. Returns the version of the database. */
export function migrate(db: Database, steps = migrations) {
	const target = BASELINE + steps.length;
	db.run('PRAGMA busy_timeout = 5000');
	// SQLite's documented way to rebuild a table needs this off, and it cannot change
	// inside a transaction. The server turns it on after this step.
	db.run('PRAGMA foreign_keys = OFF');
	db.run('BEGIN IMMEDIATE');
	try {
		const current = version(db);
		if (current < BASELINE || current > target)
			throw Error(
				`Database version ${current} is not supported (expected ${BASELINE} to ${target}); database left unchanged`
			);
		if (current < target) {
			for (const sql of steps.slice(current - BASELINE)) db.run(sql);
			if (db.query('PRAGMA foreign_key_check').all().length)
				throw Error('A migration broke a link between tables; database left unchanged');
			db.run(`PRAGMA user_version = ${target}`);
		}
		db.run('COMMIT');
	} catch (error) {
		db.run('ROLLBACK');
		throw error;
	}
	return target;
}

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
const migrations: readonly string[] = [];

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

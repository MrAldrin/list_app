// Self-contained: the deployment tool sends this file to Bun over standard input.
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function verify(path) {
	const db = new Database(path, { readonly: true });
	try {
		const integrity = db.query('PRAGMA integrity_check').values();
		if (
			integrity.length !== 1 ||
			integrity[0][0] !== 'ok' ||
			db.query('PRAGMA foreign_key_check').all().length
		) {
			throw Error('Backup integrity or foreign key check failed');
		}
		// Older databases have no pictures.
		if (!db.query("SELECT 1 FROM sqlite_master WHERE name = 'item_pictures'").get()) return [];
		return db.query('SELECT uid, size, sha256 FROM item_pictures ORDER BY id').all();
	} finally {
		db.close();
	}
}

const source = realpathSync(process.env.DB_SOURCE);
if (process.argv.includes('--verify')) {
	// Verify privately: opening a WAL-mode snapshot can create sidecars.
	const folder = mkdtempSync(join(tmpdir(), 'list-verify-'));
	try {
		const path = join(folder, 'copy.db');
		writeFileSync(path, readFileSync(source), { flag: 'wx', mode: 0o600 });
		// The picture files that belong to this copy, for the deployment tool.
		console.log(JSON.stringify(verify(path)));
	} finally {
		rmSync(folder, { recursive: true });
	}
} else {
	const folder = mkdtempSync(join(tmpdir(), 'list-backup-'));
	try {
		const path = join(folder, 'copy.db');
		const db = new Database(source, { readonly: true });
		try {
			// Pin one SQLite read snapshot, including committed WAL pages. Never copy the live file.
			db.run('BEGIN');
			db.query('SELECT count(*) FROM sqlite_master').get();
			writeFileSync(path, db.serialize(), { flag: 'wx', mode: 0o600 });
		} finally {
			db.close();
		}
		verify(path);
		const data = readFileSync(path);
		const sha256 = createHash('sha256').update(data).digest('hex');
		console.log('BACKUP_RESULT ' + JSON.stringify({ sha256, size: data.length }));
		console.log('BACKUP_DATA_BEGIN');
		console.log(
			data
				.toString('base64')
				.match(/.{1,76}/g)
				.join('\n')
		);
		console.log('BACKUP_DATA_END');
	} finally {
		rmSync(folder, { recursive: true });
	}
}

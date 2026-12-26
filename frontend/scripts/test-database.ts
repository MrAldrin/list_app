// Development only. Never imported by the server; no implicit path.
import { Database } from 'bun:sqlite';
import { randomBytes } from 'node:crypto';
import { closeSync, openSync, readFileSync, unlinkSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { addSqlFunctions, migrate } from '../src/lib/server/database';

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
		addSqlFunctions(db);
		migrate(db);
	} catch (error) {
		unlinkSync(path);
		throw error;
	}
}

if (import.meta.main) {
	const path = process.env.DB_PATH;
	if (!path || !isAbsolute(path)) throw Error('Expected an absolute DB_PATH');
	createTestDatabase(
		path,
		process.env.APP_PASSWORD ?? '',
		process.argv[2] === '--browser' ? 4 : 12
	);
}

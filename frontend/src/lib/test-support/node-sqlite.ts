// Vitest runs under Node. Adapt just the native calls used by Effect's Bun driver.
// SQL, constraints, transactions, the driver's lock policy and server handlers are real.
import { DatabaseSync } from 'node:sqlite';
import { statSync } from 'node:fs';

export class Database extends DatabaseSync {
	constructor(filename: string, options: { create: boolean }) {
		if (!options.create) statSync(filename);
		super(filename, { enableForeignKeyConstraints: false });
	}
	run(sql: string) {
		this.exec(sql);
	}
	query(sql: string) {
		const statement = this.prepare(sql);
		return {
			safeIntegers: (enabled: boolean) => statement.setReadBigInts(enabled),
			all: statement.all.bind(statement)
		};
	}
}

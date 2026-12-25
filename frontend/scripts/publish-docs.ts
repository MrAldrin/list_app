import { spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const folder = join(homedir(), '.local/share/list_app');
const script = fileURLToPath(new URL('../../docs-site/publish-latest.ts', import.meta.url));
// One job at a time. Each job looks up the newest revision after its wait, so the last one wins.
const command = ['flock', join(folder, 'docs-publish.lock'), 'bun', '--no-env-file', script];

/** Start the docs job and return at once. It keeps running after the caller ends. */
export function publishDocs(log = join(folder, 'docs-publish.log'), [program, ...args] = command) {
	try {
		mkdirSync(folder, { recursive: true, mode: 0o700 });
		// A new file, because an earlier job may still write to the old one.
		rmSync(log, { force: true });
		const output = openSync(log, 'w', 0o600);
		const job = spawn(program, args, { detached: true, stdio: ['ignore', output, output] });
		job.on('error', (error) => console.warn(`Docs not published: ${error.message}`));
		job.unref();
		closeSync(output);
		console.log(`Publishing the docs in the background. Log: ${log}`);
	} catch (error) {
		// The caller's own work is done, so a docs problem must not fail it.
		console.warn(`Docs not published: ${error}`);
	}
}

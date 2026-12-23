import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { ENTRY, FRONTEND } from './server';

const BUILD_INPUTS = [
	'src',
	'static',
	'install',
	'patches',
	'package.json',
	'bun.lock',
	'vite.config.ts',
	'tsconfig.json'
];

function newestInput(): number {
	const files = BUILD_INPUTS.flatMap((name) => {
		const input = path.join(FRONTEND, name);
		if (!statSync(input).isDirectory()) return [input];
		return readdirSync(input, { recursive: true, withFileTypes: true })
			.filter((entry) => entry.isFile() && !entry.name.endsWith('.test.ts'))
			.map((entry) => path.join(entry.parentPath, entry.name));
	});
	return Math.max(...files.map((file) => statSync(file).mtimeMs));
}

/** Make sure frontend/build-ts matches frontend/src; build it if needed. */
export default function buildApp(): void {
	if (existsSync(ENTRY) && statSync(ENTRY).mtimeMs >= newestInput()) return;
	console.log('Building the app (bun run build:ts)');
	const result = spawnSync('bun', ['run', 'build:ts'], { cwd: FRONTEND, encoding: 'utf8' });
	if (result.error) throw new Error('Bun is not on PATH, so the app cannot be built.');
	if (result.status !== 0 || !existsSync(ENTRY))
		throw new Error(`\`bun run build:ts\` failed in frontend/:\n${result.stdout}${result.stderr}`);
}

/** Run one group of tests, with the browser locks. Guide: docs/browser-testing.md#test-tiers. */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

export const FRONTEND = fileURLToPath(new URL('../', import.meta.url));
// Machine-wide first, then the older lock of this app. Every runner keeps this order.
const LOCKS = [
	'/home/hsa/.local/state/night-loop/browser.lock',
	'/home/hsa/.local/state/night-loop/list_app/browser.lock'
];
// Measured limit for this machine. Chromium alone uses the six of playwright.config.ts.
const MIXED_ENGINES = '--workers=4';
const CHROMIUM = '--project=chromium';

export const TIERS = [
	'frontend',
	'smoke',
	'core',
	'browser',
	'cross-engine',
	'phone-look',
	'android',
	'affected-browser',
	'full'
] as const;
export type Tier = (typeof TIERS)[number];

export function playwright(...args: string[]): string[] {
	return [
		...LOCKS.flatMap((lock) => ['flock', lock]),
		...['node', 'node_modules/@playwright/test/cli.js', 'test', ...args]
	];
}

/** Playwright takes a path as a pattern, so a wrong path would select nothing or too much. */
function checkPaths(paths: string[]): string[] {
	if (!paths.length) throw Error('affected-browser needs the paths of browser tests');
	for (const name of paths) {
		const file = path.resolve(FRONTEND, name.replace(/(:\d+){1,2}$/, ''));
		const inside = `${file}/`.startsWith(path.join(FRONTEND, 'browser-tests/'));
		if (!inside || !existsSync(file)) throw Error(`Not an existing browser test path: ${name}`);
	}
	return paths;
}

export function commands(tier: Tier, paths: string[] = [], list = false): string[][] {
	if (paths.length && tier !== 'affected-browser')
		throw Error('Paths are only for affected-browser');
	const vitest = ['bun', 'run', list ? 'test:list' : 'test'];
	const browser = (...args: string[]) => playwright(...args, ...(list ? ['--list'] : []));
	switch (tier) {
		case 'frontend':
			return [vitest];
		case 'smoke':
		case 'core':
			return [browser(CHROMIUM, '--grep', `@${tier}`)];
		case 'browser':
			return [browser(CHROMIUM)];
		case 'cross-engine':
			return [browser('--project=firefox', '--project=webkit', MIXED_ENGINES)];
		case 'phone-look':
			return [browser('--project=phone-look')];
		case 'android': // Needs the emulator, so no other tier includes it.
			return [browser('--config=playwright.android.config.ts')];
		case 'affected-browser':
			return [browser(CHROMIUM, ...checkPaths(paths))];
		case 'full':
			return [vitest, browser(MIXED_ENGINES)];
	}
}

type Runner = (command: string[]) => number;
const execute: Runner = ([program, ...args]) => {
	const result = spawnSync(program, args, { cwd: FRONTEND, stdio: 'inherit' });
	if (result.error) throw result.error;
	return result.status ?? 1;
};

/** Stop at the first failure and return its exit code. */
export function runTier(args: string[], run: Runner = execute): number {
	const { values, positionals } = parseArgs({
		args,
		allowPositionals: true,
		options: { list: { type: 'boolean' }, trace: { type: 'boolean' } }
	});
	const [name, ...paths] = positionals;
	const tier = TIERS.find((known) => known === name);
	if (!tier) throw Error(`Choose a tier: ${TIERS.join(', ')}`);
	if (values.trace && tier !== 'affected-browser') throw Error('--trace is for affected-browser');
	for (const base of commands(tier, paths, values.list)) {
		const command = values.trace ? [...base, '--trace', 'on'] : base;
		console.log(command.join(' '));
		const status = run(command);
		if (status) return status;
	}
	return 0;
}

if (import.meta.main) {
	try {
		process.exitCode = runTier(process.argv.slice(2));
	} catch (error) {
		console.error(error instanceof Error ? error.message : error);
		process.exitCode = 2;
	}
}

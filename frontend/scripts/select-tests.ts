/** Print test commands for the current change. It never runs a test. Guide: docs/testing.md. */
import { execFileSync } from 'node:child_process';
import { realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { playwright } from './test-tier';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const DOCS_TEST = 'frontend/scripts/build-docs-site.test.ts';

// Explicit starting sets. An area that is not listed runs everything; nothing is guessed.
export const SCRIPTS: Record<string, string> = {
	'frontend/scripts/backup-snapshot.js': 'frontend/scripts/deploy-backup.test.ts',
	'frontend/scripts/build-docs-site.ts': DOCS_TEST,
	'frontend/scripts/deploy-backup.ts': 'frontend/scripts/deploy-backup.test.ts',
	'frontend/scripts/seed-test-data.ts': 'frontend/scripts/seed-test-data.test.ts',
	'frontend/scripts/serve-local.ts': 'frontend/scripts/serve-local.test.ts'
};
const server = (name: string) => `frontend/src/lib/server/${name}.ts`;
const ui = (name: string) => `frontend/src/lib/ui/${name}`;
const browser = (name: string) => `frontend/browser-tests/${name}.spec.ts`;

const REMINDER_SOURCES = new Set(
	['op-due', 'zoned-time', 'reminder-rules', 'reminder-policies', 'reminder-preview'].map(server)
);
export const REMINDER_TESTS = [
	...['reminders.test', 'operations.test'].map(server),
	...[
		'server-reminders',
		'item-date',
		'due-center',
		'due-center-phone',
		'policy-editor',
		'timed-due-offline'
	].map(browser)
];
const THEME_SOURCES = new Set(
	[
		'theme.ts',
		'theme.svelte.ts',
		'ThemeToggle.svelte',
		'ThemeMenuItem.svelte',
		'AppearanceDialog.svelte'
	].map(ui)
);
export const THEME_TESTS = [
	...['theme.test.ts', 'theme.svelte.test.ts'].map(ui),
	'frontend/src/app-colors.test.ts',
	...[
		'theme',
		'toasts',
		'dialog',
		'bottom-bar',
		'accessibility',
		'tap-targets',
		'phone-fixes',
		'compat'
	].map(browser)
];

export type Change = [status: string, path: string];
export type Selection = { mode: 'empty' | 'selected' | 'full'; tests: string[]; reasons: string[] };

function regularFileInside(root: string, name: string): boolean {
	if (path.isAbsolute(name) || name.split('/').includes('..') || /[\n\t]/.test(name)) return false;
	const file = path.join(root, name);
	if (!statSync(file, { throwIfNoEntry: false })?.isFile()) return false;
	return realpathSync(file).startsWith(realpathSync(root) + path.sep);
}

/** The tests for one changed file, or undefined for an area without an explicit set. */
function testsFor(name: string): string[] | undefined {
	if (Object.hasOwn(SCRIPTS, name)) return [SCRIPTS[name]];
	if (REMINDER_SOURCES.has(name)) return REMINDER_TESTS;
	if (THEME_SOURCES.has(name)) return THEME_TESTS;
	if (/^frontend\/(src\/.+|scripts\/[^/]+)\.test\.ts$/.test(name)) return [name];
	if (/^frontend\/browser-tests\/[^/]+\.spec\.ts$/.test(name)) return [name];
	if (/^docs\/background\/.+\.md$/.test(name)) return [];
	if (/^(docs\/.+|README|ARCHITECTURE)\.md$/.test(name)) return [DOCS_TEST];
	return undefined;
}

/** Any uncertainty means the full set. */
export function select(changes: Change[], root = ROOT): Selection {
	if (!changes.length) return { mode: 'empty', tests: [], reasons: ['No changes; no tests ran.'] };
	const full = (reason: string): Selection => ({ mode: 'full', tests: [], reasons: [reason] });
	const tests = new Set<string>();
	const reasons: string[] = [];
	for (const [status, name] of changes) {
		if (status !== 'M' || !regularFileInside(root, name))
			return full(`Unsafe, new, deleted or renamed path: ${status} ${JSON.stringify(name)}`);
		const found = testsFor(name);
		if (!found) return full(`Shared/config/helper or unknown area: ${name}`);
		if (!found.every((test) => regularFileInside(root, test)))
			return full(`Missing mapped test for ${name}`);
		for (const test of found) tests.add(test);
		reasons.push(`${name}: ${found.join(', ') || 'background prose only'}`);
	}
	return { mode: 'selected', tests: [...tests].sort(), reasons };
}

/** Shell commands for the repository root. Browser commands keep all engines and both locks. */
export function commands({ mode, tests }: Pick<Selection, 'mode' | 'tests'>): string[] {
	if (mode === 'empty') return [];
	const line = (command: string[], paths: string[]) => {
		const words = [...command, ...paths].map((word) =>
			/^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", `'"'"'`)}'`
		);
		return `(cd frontend && ${words.join(' ')})`;
	};
	const vitest = ['bun', 'run', 'test'];
	const browsers = playwright('--workers=4');
	if (mode === 'full') return [line(vitest, []), line(browsers, [])];
	const paths = tests.map((test) => test.replace(/^frontend\//, ''));
	const inBrowser = paths.filter((name) => name.startsWith('browser-tests/'));
	const others = paths.filter((name) => !inBrowser.includes(name));
	return [
		...(others.length ? [line(vitest, others)] : []),
		...(inBrowser.length ? [line(browsers, inBrowser)] : [])
	];
}

export function parseDiff(names: string, summary: string): Change[] {
	const lines = (text: string) => text.split('\n').filter(Boolean);
	const changes = lines(summary).map((line): Change => {
		if (line.length < 3 || line[1] !== ' ') throw Error('Ambiguous jj summary');
		return [line[0], line.slice(2)];
	});
	const sorted = (list: string[]) => JSON.stringify([...list].sort());
	if (sorted(changes.map(([, name]) => name)) !== sorted(lines(names)))
		throw Error('Diff names and status disagree');
	return changes;
}

type Jj = (...args: string[]) => string;
const runJj: Jj = (...args) =>
	execFileSync('jj', ['--no-pager', ...args], { cwd: ROOT, encoding: 'utf8' }).trim();

function changesBetween(jj: Jj, base: string, candidate: string): Change[] {
	const commits = (revision: string) =>
		jj('log', '-r', revision, '--no-graph', '-T', 'commit_id ++ "\\n"');
	const [from, to] = [commits(base), commits(candidate)];
	if (![from, to].every((id) => /^[0-9a-f]{40}$/.test(id)))
		throw Error('Base and candidate must each resolve to one commit');
	console.log(`Base: ${from}\nCandidate: ${to}`);
	// The file checks look at this folder, so another revision would give wrong answers.
	if (to !== commits('@')) throw Error('Candidate is not the current workspace revision');
	const diff = (format: string) => jj('diff', '--from', from, '--to', to, format);
	return parseDiff(diff('--name-only'), diff('--summary'));
}

export function main(args: string[], jj: Jj = runJj): void {
	const { values } = parseArgs({
		args,
		options: {
			base: { type: 'string', default: 'integration' },
			candidate: { type: 'string', default: '@' }
		}
	});
	console.log(
		'Optional feedback only. Required checks are unchanged. Run from the repository root.'
	);
	let selection: Selection;
	try {
		selection = select(changesBetween(jj, values.base, values.candidate));
	} catch (error) {
		selection = { mode: 'full', tests: [], reasons: [`Invalid base/candidate/diff: ${error}`] };
	}
	console.log(`Mode: ${selection.mode}`);
	for (const reason of selection.reasons) console.log(`Reason: ${reason}`);
	for (const command of commands(selection)) console.log(command);
	console.log('No tests were executed. Check separately whether Android is affected.');
}

if (import.meta.main) main(process.argv.slice(2));

import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
	commands,
	main,
	parseDiff,
	REMINDER_TESTS,
	SCRIPTS,
	select,
	THEME_TESTS
} from './select-tests';

const theme = 'frontend/src/lib/ui/theme.ts';
const reminders = 'frontend/src/lib/server/reminder-rules.ts';
const deploy = 'frontend/scripts/deploy-backup.ts';
const mapped = [
	...Object.keys(SCRIPTS),
	...Object.values(SCRIPTS),
	...REMINDER_TESTS,
	...THEME_TESTS,
	theme,
	reminders
];
let root: string;
const touch = (name: string) => {
	mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
	writeFileSync(path.join(root, name), '');
};
const changed = (...names: string[]) =>
	select(
		names.map((name) => ['M', name]),
		root
	);

beforeEach(() => {
	root = mkdtempSync(path.join(tmpdir(), 'select-tests-'));
	for (const name of [...mapped, 'docs/testing.md', 'docs/background/note.md']) touch(name);
});
afterEach(() => {
	vi.restoreAllMocks();
	rmSync(root, { recursive: true, force: true });
});

it('maps only to files that exist in this repository', () => {
	const repository = path.resolve(import.meta.dirname, '../..');
	expect(mapped.filter((name) => !existsSync(path.join(repository, name)))).toEqual([]);
});

it('selects the test of a script, a changed test itself, and nothing for background prose', () => {
	expect(changed(deploy)).toMatchObject({ mode: 'selected', tests: [SCRIPTS[deploy]] });
	for (const name of ['frontend/browser-tests/theme.spec.ts', SCRIPTS[deploy], THEME_TESTS[0]])
		expect(changed(name)).toMatchObject({ mode: 'selected', tests: [name] });
	expect(changed('docs/background/note.md')).toMatchObject({ mode: 'selected', tests: [] });
	expect(changed('docs/testing.md').tests).toEqual(['frontend/scripts/build-docs-site.test.ts']);
});

it('joins the sets of two areas and keeps all engines and both locks', () => {
	const selection = changed(theme, reminders);
	expect(selection.mode).toBe('selected');
	expect(selection.tests).toEqual([...new Set([...THEME_TESTS, ...REMINDER_TESTS])].sort());
	const [vitest, browser] = commands(selection);
	expect(vitest).toMatch(/^\(cd frontend && bun run test src\//);
	expect(browser).toMatch(
		/^\(cd frontend && flock \S+ flock \S+ node .* --workers=4 browser-tests/
	);
	expect(browser).not.toContain('--project');
});

it('runs everything for shared files, unknown areas and mixed changes', () => {
	for (const name of [
		'frontend/src/lib/data/index.ts',
		'frontend/src/service-worker.ts',
		'frontend/browser-tests/support/server.ts',
		'frontend/package.json',
		'AGENTS.md',
		'unknown'
	]) {
		touch(name);
		expect(changed(name).mode, name).toBe('full');
		expect(changed(deploy, name).mode, name).toBe('full');
	}
	const full = commands({ mode: 'full', tests: [] });
	expect(full[0]).toBe('(cd frontend && bun run test)');
	expect(full[1]).toMatch(/flock .* test --workers=4\)$/);
});

it('runs everything for added, deleted, renamed, missing or unsafe paths', () => {
	for (const status of ['A', 'D', 'R', 'C', '?'])
		expect(select([[status, deploy]], root).mode).toBe('full');
	symlinkSync(import.meta.filename, path.join(root, 'docs/outside.md'));
	for (const name of ['../outside', '/absolute', 'missing', 'bad\nname', 'docs/outside.md'])
		expect(changed(name).mode, name).toBe('full');
	rmSync(path.join(root, REMINDER_TESTS[0]));
	expect(changed(reminders).mode).toBe('full');
});

it('prints nothing to run without changes', () => {
	expect(select([], root).mode).toBe('empty');
	expect(commands({ mode: 'empty', tests: [] })).toEqual([]);
});

it('quotes a path that the shell would split', () => {
	expect(commands({ mode: 'selected', tests: ["frontend/src/a b's.test.ts"] })).toEqual([
		`(cd frontend && bun run test 'src/a b'"'"'s.test.ts')`
	]);
});

it('refuses a diff whose two formats disagree', () => {
	expect(parseDiff('a\n', 'M a\n')).toEqual([['M', 'a']]);
	for (const [names, summary] of [
		['a', 'M b'],
		['a', 'broken'],
		['a', '']
	])
		expect(() => parseDiff(names, summary)).toThrow();
});

it('falls back to everything when jj fails or names another revision', () => {
	const log = vi.spyOn(console, 'log').mockImplementation(() => {});
	const printed = () => log.mock.calls.map(([line]) => String(line)).join('\n');
	main([], () => {
		throw Error('no jj');
	});
	expect(printed()).toMatch(/Mode: full\nReason: .*no jj/);
	log.mockClear();
	main(['--candidate', 'other'], (...args) => (args.includes('@') ? 'a' : 'b').repeat(40));
	expect(printed()).toMatch(/Mode: full\nReason: .*not the current workspace revision/);
	log.mockClear();
	main([], (...args) => (args[0] === 'log' ? 'a'.repeat(40) : ''));
	expect(printed()).toContain('Mode: empty');
});

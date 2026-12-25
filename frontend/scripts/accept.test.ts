import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { accept } from './accept';
import { publishDocs } from './publish-docs';

let folder: string;
beforeEach(() => {
	folder = mkdtempSync(join(tmpdir(), 'accept-'));
	vi.spyOn(console, 'log').mockImplementation(() => {});
	vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
	vi.restoreAllMocks();
	rmSync(folder, { recursive: true, force: true });
});

it('moves integration forward only, then publishes the docs', () => {
	const run = ([command, ...args]: string[]) =>
		execFileSync(command, args, {
			cwd: folder,
			env: { ...process.env, JJ_USER: 'Test', JJ_EMAIL: 'test@example.com' },
			encoding: 'utf8',
			stdio: 'pipe'
		});
	const docs = vi.fn();
	const at = () =>
		run(['jj', 'log', '--no-graph', '-r', 'integration', '-T', 'description.first_line()']);
	run(['jj', 'git', 'init', '--quiet']);
	run(['jj', 'describe', '-m', 'sideways']);
	run(['jj', 'new', 'root()', '-m', 'base']);
	run(['jj', 'bookmark', 'set', 'main', 'integration', '-r', '@']);
	run(['jj', 'new', '-m', 'work']);
	run(['jj', 'new']);

	expect(() => accept([], run, docs)).toThrow(/Usage/);
	expect(() => accept(['@'], run, docs)).toThrow(/no description/);
	expect(() => accept(['main::@-'], run, docs)).toThrow(/more than one/);
	expect(() => accept(['subject(sideways)'], run, docs)).toThrow(/does not include main/);
	expect(at()).toBe('base');
	expect(docs).not.toHaveBeenCalled();

	accept(['@-'], run, docs);
	expect(at()).toBe('work');
	expect(docs).toHaveBeenCalledOnce();
	expect(() => accept(['main'], run, docs)).toThrow(/backwards/);
	expect(docs).toHaveBeenCalledOnce();
});

it('starts the docs job without waiting, and a fault does not stop the caller', async () => {
	const log = join(folder, 'docs.log');
	const go = join(folder, 'go');
	publishDocs(log, [
		'sh',
		'-c',
		`until test -e '${go}'; do sleep 0.02; done; echo out; echo err >&2`
	]);
	expect(readFileSync(log, 'utf8')).toBe('');
	writeFileSync(go, '');
	await vi.waitFor(() => expect(readFileSync(log, 'utf8')).toBe('out\nerr\n'));
	publishDocs(log, ['/no/such/program']);
	await vi.waitFor(() =>
		expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('ENOENT'))
	);
	const missing = join(folder, 'missing/docs.log');
	publishDocs(missing, ['true']);
	expect(existsSync(missing)).toBe(false);
	expect(console.warn).toHaveBeenCalledTimes(2);
});

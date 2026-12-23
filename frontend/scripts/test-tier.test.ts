import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { commands, FRONTEND, playwright, runTier, type Tier, TIERS } from './test-tier';

// Owner-approved list. A test joins or leaves the core tier only with a change here too.
const CORE = `
accessibility.spec.ts focus returns to the opener after a dialog
compat.spec.ts new server version blocks writes until reload
due-center.spec.ts bell counts overdue and today and groups the panel
due-center.spec.ts bell opens and closes from the keyboard
due-center.spec.ts timed due requires zone and shows server confirmation
items.spec.ts add restore check quantity edit and undo
items.spec.ts suggestion keyboard tab and touch selection
live.spec.ts password change revokes open pages
live.spec.ts two phones see each others changes
offline-conflicts.spec.ts password reset holds edits after sign in and reload (discard)
offline-conflicts.spec.ts password reset holds edits after sign in and reload (send)
offline-conflicts.spec.ts refused tick is listed and save mine anyway applies
offline-conflicts.spec.ts sign out with waiting changes asks first
offline-reconnect.spec.ts losing the network keeps the open page editable then back
offline-reconnect.spec.ts reconnect needs validation and feed then shows other devices changes
offline-reconnect.spec.ts reset share link clears only that saved share
offline-reconnect.spec.ts revoked password clears saved room on reconnect
offline.spec.ts offline edits survive a reload and reach the server
offline.spec.ts offline logout clears room but keeps share and marker
offline.spec.ts saved room and share views edit offline except online only actions
policy-editor.spec.ts two installations and share link do not leak policy
private-reminders.spec.ts enrollment settings and offline draft
private-reminders.spec.ts revoked grant needs explicit resume
room-switcher.spec.ts switching to a room without access asks for its password
rooms.spec.ts reload during logout hides the room and retries (false)
rooms.spec.ts reload during logout hides the room and retries (true)
rooms.spec.ts start page login and remembered room
service-worker.spec.ts built worker takes over and serves a cold offline deep link
service-worker.spec.ts real build swap waits for a stored room change
share.spec.ts visitor views and edits by link and reset stops it
share.spec.ts without room access the share page reveals nothing about the room
share.spec.ts writes sent after a reset change nothing
tap-targets.spec.ts list page tap areas are 44px tall`
	.trim()
	.split('\n');

const SMOKE = [
	'due-center.spec.ts bell counts overdue and today and groups the panel',
	'items.spec.ts add restore check quantity edit and undo',
	'offline-reconnect.spec.ts reconnect needs validation and feed then shows other devices changes',
	'share.spec.ts visitor views and edits by link and reset stops it'
];

type Suite = {
	suites?: Suite[];
	specs: { file: string; title: string; tags: string[]; tests: { projectName: string }[] }[];
};
type Selected = { project: string; name: string; tags: string[] };

/** Ask Playwright which tests a tier selects. It starts no browser and no server. */
async function select(tier: Tier): Promise<Selected[]> {
	const command = commands(tier, [], true).at(-1)!;
	const [program, ...args] = command.slice(command.indexOf('node'));
	const { stdout } = await promisify(execFile)(program, [...args, '--reporter=json'], {
		cwd: FRONTEND,
		encoding: 'utf8',
		maxBuffer: 64 * 1024 * 1024
	});
	const specs = (suite: Suite): Suite['specs'] => [
		...suite.specs,
		...(suite.suites ?? []).flatMap(specs)
	];
	return (JSON.parse(stdout) as { suites: Suite[] }).suites
		.flatMap(specs)
		.flatMap(({ file, title, tags, tests }) =>
			tests.map(({ projectName }) => ({ project: projectName, name: `${file} ${title}`, tags }))
		);
}
let smoke: Selected[];
let core: Selected[];
let full: Selected[];
beforeAll(async () => {
	[smoke, core, full] = await Promise.all([select('smoke'), select('core'), select('full')]);
});
const names = (tests: Selected[]) => tests.map(({ name }) => name).sort();

beforeEach(() => void vi.spyOn(console, 'log').mockImplementation(() => {}));
afterEach(() => vi.restoreAllMocks());

it('selects exactly the approved core and smoke tests, on Chromium', () => {
	expect(names(core)).toEqual(CORE);
	expect(names(core.filter(({ tags }) => tags.includes('smoke')))).toEqual(SMOKE);
	expect(new Set(core.map(({ project }) => project))).toEqual(new Set(['chromium']));
	expect(names(smoke)).toEqual(SMOKE);
});

it('runs every test on Chromium, and only the tagged ones on Firefox and WebKit', () => {
	const on = (project: string) => full.filter((test) => test.project === project);
	const everyEngine = names(on('chromium').filter(({ tags }) => tags.includes('all-engines')));
	expect(everyEngine.length).toBeGreaterThan(0);
	expect(names(on('firefox'))).toEqual(everyEngine);
	expect(names(on('webkit'))).toEqual(everyEngine);
	expect(names(on('phone-look'))).toEqual(['phone-look.spec.ts phone look']);
	expect(new Set(names(full))).toEqual(
		new Set([...names(on('chromium')), ...names(on('phone-look'))])
	);
});

it('takes both browser locks in order, and lists the same selection that it runs', () => {
	for (const tier of TIERS) {
		const paths = tier === 'affected-browser' ? ['browser-tests/items.spec.ts:54'] : [];
		const run = commands(tier, paths);
		const list = commands(tier, paths, true);
		expect(run.length).toBe(tier === 'full' ? 2 : 1);
		for (const [index, command] of run.entries()) {
			if (command[0] === 'bun') {
				expect(command).toEqual(['bun', 'run', 'test']);
				expect(list[index]).toEqual(['bun', 'run', 'test:list']);
				continue;
			}
			expect(command.slice(0, 4)).toEqual([
				'flock',
				'/home/hsa/.local/state/night-loop/browser.lock',
				'flock',
				'/home/hsa/.local/state/night-loop/list_app/browser.lock'
			]);
			expect(list[index]).toEqual([...command, '--list']);
		}
	}
});

it('uses four workers for several engines and the configured six for Chromium', () => {
	for (const tier of ['smoke', 'core', 'browser'] as const) {
		expect(commands(tier)[0]).toContain('--project=chromium');
		expect(commands(tier)[0].join(' ')).not.toContain('--workers');
	}
	expect(commands('cross-engine')[0]).toContain('--workers=4');
	expect(commands('full')[1]).toContain('--workers=4');
	expect(commands('full')[1].join(' ')).not.toMatch(/--project|--grep/);
});

it('refuses unknown tiers and paths that select nothing', () => {
	for (const args of [
		[],
		['python'],
		['core', 'browser-tests/items.spec.ts'],
		['core', '--trace'],
		['affected-browser'],
		['affected-browser', 'src'],
		['affected-browser', 'browser-tests-old'],
		['affected-browser', '../../another-checkout/frontend/browser-tests'],
		['affected-browser', 'browser-tests/missing.spec.ts']
	]) {
		const run = vi.fn(() => 0);
		expect(() => runTier(args, run), args.join(' ')).toThrow();
		expect(run).not.toHaveBeenCalled();
	}
});

it('stops at the first failure and returns its exit code', () => {
	const run = vi.fn(() => 7);
	expect(runTier(['full'], run)).toBe(7);
	expect(run).toHaveBeenCalledTimes(1);
	run.mockReturnValue(0);
	expect(runTier(['full'], run)).toBe(0);
	expect(run).toHaveBeenCalledTimes(3);
	expect(runTier(['core', '--list'], run)).toBe(0);
	expect(run).toHaveBeenLastCalledWith(commands('core', [], true)[0]);
	const file = 'browser-tests/items.spec.ts';
	expect(runTier(['affected-browser', file, '--trace'], run)).toBe(0);
	expect(run).toHaveBeenLastCalledWith([
		...playwright('--project=chromium', file),
		'--trace',
		'on'
	]);
});

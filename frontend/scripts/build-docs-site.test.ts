import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	realpathSync,
	renameSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse, stringify, type TomlTable } from 'smol-toml';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
	ALLIUM_SPECS,
	buildSite,
	checkOwnership,
	eligibleSources,
	excludedRoutes,
	linkSources,
	redirectHtml,
	validateSite,
	withScratch
} from './build-docs-site';

const repository = path.resolve(import.meta.dirname, '../..');
let folder: string;
let root: string;
const at = (...parts: string[]) => path.join(root, ...parts);
const read = (name: string) => readFileSync(at(name), 'utf8');

function write(files: Record<string, string>, base = root): void {
	for (const [name, text] of Object.entries(files)) {
		mkdirSync(path.dirname(path.join(base, name)), { recursive: true });
		writeFileSync(path.join(base, name), text);
	}
}

/** The privacy rules of the real configuration, without its navigation. */
function writeConfig(change: Record<string, string> = {}, extraRule = ''): void {
	const real = parse(readFileSync(path.join(repository, 'zensical.toml'), 'utf8'));
	const { exclude_docs } = real.project as TomlTable;
	const project = {
		site_name: 'Synthetic privacy test',
		site_url: 'http://localhost/',
		docs_dir: '.',
		site_dir: 'site',
		exclude_docs: `${exclude_docs as string}\n${extraRule}`,
		...change
	};
	write({ 'zensical.toml': stringify({ project }) });
}

/** A stand-in for Zensical: one page per Markdown file, with the file's own text. */
const generate = vi.fn((configFile: string) => {
	const scratch = path.dirname(configFile);
	const routes: string[] = [];
	for (const entry of readdirSync(scratch, { recursive: true, encoding: 'utf8' })) {
		if (!entry.endsWith('.md')) continue;
		const { dir, name } = path.parse(entry);
		const route = ['README', 'index'].includes(name) ? dir : path.posix.join(dir, name);
		const text = readFileSync(path.join(scratch, entry), 'utf8');
		write({ [path.join('output', route, 'index.html')]: `<h1>${text}</h1>` }, scratch);
		routes.push(route);
	}
	const items = routes.map((location) => ({ location }));
	write({ 'output/search.json': JSON.stringify({ items }) }, scratch);
});

/** A generated site with one start page. */
function makeSite(html: string, locations = ['']): string {
	const items = locations.map((location) => ({ location }));
	write({ 'site/index.html': html, 'site/search.json': JSON.stringify({ items }) });
	return at('site');
}

function writeSmallProject(): void {
	writeConfig();
	write({
		'README.md': '# Home\n',
		'docs/index.md': '# First text\n',
		'docs/preview-exclusions.md': '# Preview exclusions\n'
	});
}

beforeEach(() => {
	folder = realpathSync(mkdtempSync(path.join(tmpdir(), 'docs-site-')));
	root = path.join(folder, 'project');
	mkdirSync(root);
	generate.mockClear();
});
afterEach(() => {
	vi.restoreAllMocks();
	rmSync(folder, { recursive: true, force: true });
});

it.each([
	['site', 'the whole output folder'],
	['site/nested-link', 'a folder in the output']
])('refuses a symlink at %s and leaves its target alone', (link) => {
	writeConfig();
	write({ 'external/keep.txt': 'keep me' }, folder);
	mkdirSync(path.dirname(at(link)), { recursive: true });
	symlinkSync(path.join(folder, 'external'), at(link));
	expect(() => buildSite(root, generate)).toThrow(/output symlink/);
	expect(generate).not.toHaveBeenCalled();
	expect(readlinkSync(at(link))).toBe(path.join(folder, 'external'));
	expect(readFileSync(path.join(folder, 'external/keep.txt'), 'utf8')).toBe('keep me');
});

it.each([
	'README.md',
	'AGENTS.md',
	'ARCHITECTURE.md',
	'docs/external-link.md',
	'docs',
	'docs/nested-link',
	'plans/nested-link',
	'frontend/README.md',
	'frontend',
	'specs/README.md',
	'specs/install-paths.allium',
	'specs'
])('refuses a source symlink at %s', (link) => {
	writeConfig();
	write({ 'outside/README.md': '# EXTERNAL\n' }, folder);
	const target = path.extname(link) ? 'outside/README.md' : 'outside';
	mkdirSync(path.dirname(at(link)), { recursive: true });
	symlinkSync(path.join(folder, target), at(link));
	expect(() => buildSite(root, generate)).toThrow(/source symlink/);
	expect(generate).not.toHaveBeenCalled();
	expect(existsSync(at('site'))).toBe(false);
});

it.each([
	[{ docs_dir: 'local_only' }, '', /root docs directory/],
	[{ site_dir: '../outside' }, '', /root site/],
	[{}, '!README.md', /re-inclusions must be rooted/],
	[{ exclude_docs: '**' }, '', /misses required privacy rules: .*local_only/]
])('refuses the unsafe configuration %o %s', (change, rule, message) => {
	writeConfig(change, rule);
	write({ 'outside/keep.txt': 'keep me' }, folder);
	expect(() => buildSite(root, generate)).toThrow(message);
	expect(generate).not.toHaveBeenCalled();
	expect(existsSync(at('site'))).toBe(false);
	expect(readFileSync(path.join(folder, 'outside/keep.txt'), 'utf8')).toBe('keep me');
});

it('redirects without a section fragment', () => {
	const html = redirectHtml(
		'docs/background/deep/index.html',
		'docs/preview-exclusions/index.html'
	);
	expect(html).toContain('window.location.replace("../../preview-exclusions/")');
	expect(html).not.toContain('#');
});

it('refuses a symlink in the generated site', () => {
	const site = makeSite('');
	write({ 'outside.html': 'outside' }, folder);
	rmSync(at('site/index.html'));
	symlinkSync(path.join(folder, 'outside.html'), at('site/index.html'));
	expect(() => validateSite(site)).toThrow(/output symlink/);
});

it.each([
	['docs/private.txt', /Unapproved file/],
	['docs/page.html', /Unapproved file/],
	['docs/.hidden', /hidden path/],
	['docs/unindexed/index.html', /unindexed=docs\/unindexed/]
])('refuses the generated file %s', (name, message) => {
	const site = makeSite('');
	write({ [`site/${name}`]: 'text' });
	expect(() => validateSite(site)).toThrow(message);
});

it.each([
	['/missing/', /Broken generated link/],
	['/docs/#missing', /Broken generated anchor/],
	['#missing', /Broken generated anchor/]
])('refuses the broken link %s', (href, message) => {
	const site = makeSite(`<a href="${href}">link</a>`, ['', 'docs']);
	write({ 'site/docs/index.html': '<h1 id="present">Docs</h1>' });
	expect(() => validateSite(site)).toThrow(message);
});

it('accepts working links, other sites, and an old anchor of an excluded page', () => {
	const redirect = 'docs/background/private/index.html';
	const site = makeSite(
		`<a href="/docs/#present">1</a><a href="docs/#named">2</a><a href="https://example.com/#x">other</a>
		<a href="/docs/background/private/#old">3</a><a href="mailto:a@example.com">mail</a>`,
		['', 'docs', 'docs/preview-exclusions']
	);
	write({
		'site/docs/index.html': '<h1 id="present">Docs</h1><a name="named"></a>',
		'site/docs/preview-exclusions/index.html': '<h1>Preview exclusions</h1>',
		[`site/${redirect}`]: redirectHtml(redirect, 'docs/preview-exclusions/index.html')
	});
	// Three on the start page, and the redirect's own link.
	expect(validateSite(site, ['docs/background/private.md'], new Set([redirect]))).toBe(4);
});

it.each([
	['docs/.pytest_cache/README', /Hidden source route/],
	['unlisted/README', /Unapproved source route/],
	['specs/unlisted', /Unapproved source route/],
	['docs/../unlisted', /escapes/],
	['docs/background/private#secret-section', /Excluded route/],
	['docs/missing', /missing=docs\/missing/]
])('refuses the search index route %s', (location, message) => {
	const site = makeSite('', ['', location]);
	expect(() => validateSite(site, ['docs/background/private.md'])).toThrow(message);
});

it('builds with the real Zensical: approved sources appear, private ones do not', () => {
	writeConfig();
	const shown = [
		'README.md',
		'AGENTS.md',
		'ARCHITECTURE.md',
		'docs/index.md',
		'docs/guide.md',
		'docs/preview-exclusions.md',
		'plans/backlog.md',
		'frontend/README.md',
		'specs/README.md',
		...ALLIUM_SPECS
	];
	const hidden = [
		'.codex/AGENTS.md',
		'.pytest_cache/AGENTS.md',
		'.pytest_cache/README.md',
		'.pytest_cache/private.txt',
		'.venv/README.md',
		'docs/.codex/AGENTS.md',
		'docs/.env.synthetic',
		'docs/.hidden-file',
		'docs/.private/README.md',
		'docs/.pytest_cache/README.md',
		'docs/.venv/README.md',
		'docs/allium/README.md',
		'docs/allium/public-sharing.allium',
		'docs/background/future-folder/AGENTS.md',
		'docs/background/future-folder/README.md',
		'docs/background/future-folder/private.txt',
		'docs/background/future-review.md',
		'docs/local-network-testing.md',
		'docs/private-section/AGENTS.md',
		'docs/private-section/ARCHITECTURE.md',
		'docs/private-section/README.md',
		'docs/private.sqlite3',
		'docs/private.txt',
		'docs/private.yaml',
		'local_only/private.md',
		'plans/local_only/private.md',
		'plans/private-section/AGENTS.md',
		'plans/private-section/README.md',
		'plans/private.db',
		'plans/private.json',
		'plans/private.txt',
		'specs/.private.md',
		'specs/local_only/private.allium',
		'specs/private.allium',
		'specs/private.md',
		'unlisted/AGENTS.md',
		'unlisted/ARCHITECTURE.md',
		'unlisted/README.md',
		'unlisted/nested/AGENTS.md',
		'unlisted/nested/README.md',
		'unlisted/private.txt'
	];
	// One word without punctuation, so that the search index keeps it whole.
	const marker = (name: string) =>
		`${shown.includes(name) ? 'SHOWN' : 'HIDDEN'}${Buffer.from(name).toString('hex')}`;
	const extra: Record<string, string> = {
		'docs/index.md':
			'## Landing\n\n[guide](guide.md#guide)\n\n[excluded](background/future-review.md#private)\n',
		'docs/guide.md':
			'## Guide\n\n[landing](index.md#landing)\n\n[specs](../specs/README.md#review)\n',
		'specs/README.md': `## Review\n\n${ALLIUM_SPECS.map((name) => `- [${name}](${path.basename(name)})`).join('\n')}\n`
	};
	for (const name of [...shown, ...hidden])
		write({ [name]: `# ${marker(name)}\n\n${extra[name] ?? ''}` });

	const { redirects, links } = buildSite(root);
	expect(redirects).toBeGreaterThanOrEqual(5);
	expect(links).toBeGreaterThan(0);

	const files = readdirSync(at('site'), { recursive: true, encoding: 'utf8' }).filter((name) =>
		statSync(at('site', name)).isFile()
	);
	const output = files.map((name) => read(`site/${name}`)).join('\n');
	expect(shown.filter((name) => !output.includes(marker(name)))).toEqual([]);
	expect(hidden.filter((name) => output.includes(marker(name)))).toEqual([]);
	expect(files).toEqual(expect.arrayContaining(ALLIUM_SPECS));
	expect(read('site/docs/background/future-review/index.html')).not.toContain('#');
	expect(read('docs/background/future-review.md')).toContain(
		marker('docs/background/future-review.md')
	);
	expect(readdirSync(root).filter((name) => name.startsWith('.docs-site'))).toEqual([]);
}, 60_000);

it('stages new files as links, and nothing that is excluded', () => {
	const shown = [
		'docs/new-guide.md',
		'plans/new-plan.md',
		'specs/README.md',
		'specs/public-sharing.allium'
	];
	const hidden = [
		'docs/background/private.md',
		'docs/background/.private/secret.md',
		'docs/background/local_only/local.md',
		'docs/local-network-testing.md',
		'docs/nested/README.md',
		'specs/untracked.allium',
		'specs/untracked.md'
	];
	write(Object.fromEntries([...shown, ...hidden].map((name) => [name, name])));
	expect(eligibleSources(root)).toEqual(shown);
	expect(excludedRoutes(root)).toEqual([
		'docs/background/',
		'docs/background/private.md',
		'docs/local-network-testing.md'
	]);

	mkdirSync(at('staging'));
	linkSources(root, at('staging'), shown);
	const staged = readdirSync(at('staging'), { recursive: true, withFileTypes: true });
	const links = staged
		.filter((entry) => entry.isSymbolicLink())
		.map((entry) => path.join(path.relative(at('staging'), entry.parentPath), entry.name));
	expect(links.sort()).toEqual(shown);
	for (const name of shown) expect(realpathSync(at('staging', name))).toBe(at(name));
});

it('removes its temporary folder, but not what its links point to', () => {
	write({ 'outside/keep.txt': 'keep me' }, folder);
	const scratch = withScratch(root, (created) => {
		expect(statSync(created).mode & 0o777).toBe(0o700);
		symlinkSync(path.join(folder, 'outside'), path.join(created, 'link'));
		return created;
	});
	expect(existsSync(scratch)).toBe(false);
	expect(readFileSync(path.join(folder, 'outside/keep.txt'), 'utf8')).toBe('keep me');
	expect(() =>
		withScratch(root, () => {
			throw Error('build failed');
		})
	).toThrow('build failed');
	expect(readdirSync(root)).toEqual([]);
});

it('leaves a temporary folder alone that something else replaced', () => {
	const error = vi.spyOn(console, 'error').mockImplementation(() => {});
	const scratch = withScratch(root, (created) => {
		renameSync(created, at('moved'));
		mkdirSync(created);
		writeFileSync(path.join(created, 'keep.txt'), 'keep me');
		return created;
	});
	expect(readFileSync(path.join(scratch, 'keep.txt'), 'utf8')).toBe('keep me');
	expect(error).toHaveBeenCalledWith(expect.stringContaining('Refusing to clean'));
});

it('never replaces a site/ folder that it did not make', () => {
	writeSmallProject();
	write({ 'site/user-file.txt': 'keep me' });
	expect(() => buildSite(root, generate)).toThrow(/unowned site/);
	expect(generate).not.toHaveBeenCalled();
	expect(read('site/user-file.txt')).toBe('keep me');
});

it('keeps files, edits and folders that someone added to site/, then rebuilds without them', () => {
	writeSmallProject();
	buildSite(root, generate);
	const page = read('site/docs/index.html');
	const attempts: [() => void, RegExp, () => void][] = [
		[
			() => write({ 'site/user-added.txt': 'keep me' }),
			/unowned or missing files/,
			() => {
				expect(read('site/user-added.txt')).toBe('keep me');
				rmSync(at('site/user-added.txt'));
			}
		],
		[
			() => write({ 'site/docs/index.html': 'my edit' }),
			/modified outside/,
			() => {
				expect(read('site/docs/index.html')).toBe('my edit');
				write({ 'site/docs/index.html': page });
			}
		],
		[
			() => mkdirSync(at('site/user-folder')),
			/unowned or missing directories/,
			() => {
				expect(readdirSync(at('site/user-folder'))).toEqual([]);
				rmSync(at('site/user-folder'), { recursive: true });
			}
		]
	];
	generate.mockClear();
	for (const [change, message, restore] of attempts) {
		change();
		expect(() => buildSite(root, generate)).toThrow(message);
		restore();
	}
	expect(generate).not.toHaveBeenCalled();
	buildSite(root, generate);
	expect(() => checkOwnership(at('site'))).not.toThrow();
});

it('keeps the previous site if a check fails, and replaces it on the next good build', () => {
	writeSmallProject();
	buildSite(root, generate);
	write({ 'docs/index.md': '# Second text\n' });
	expect(() =>
		buildSite(root, generate, () => {
			throw Error('synthetic failure');
		})
	).toThrow('synthetic failure');
	expect(read('site/docs/index.html')).toContain('First text');
	buildSite(root, generate);
	expect(read('site/docs/index.html')).toContain('Second text');
	expect(readdirSync(root).filter((name) => /^\.(docs-)?site/.test(name))).toEqual([]);
});

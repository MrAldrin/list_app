/**
 * Build the local documentation preview in site/ and check it. `--serve` also shows it.
 * Guide: docs/development.md#documentation-preview-local-only.
 *
 * The generator, Zensical, sees only links to the approved source files. The result
 * replaces site/ only if every check passes and nobody else changed that folder.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmdirSync,
	rmSync,
	symlinkSync,
	writeFileSync
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Window } from 'happy-dom';
import { parse as parseToml, stringify as stringifyToml, type TomlTable } from 'smol-toml';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const ZENSICAL = 'zensical@0.0.73';
const NOTICE = 'docs/preview-exclusions.md';
const BACKGROUND = 'docs/background';
const LOCAL_NETWORK = 'docs/local-network-testing.md';
const OWNER_FILE = '.docs-site-owner.json';
const GUIDES = ['README.md', 'AGENTS.md', 'ARCHITECTURE.md'];
export const ALLIUM_SPECS = [
	'admin-invitations',
	'install-paths',
	'item-operations',
	'public-sharing',
	'reminder-settings',
	'room-access',
	'sync-offline',
	'tags-visibility'
].map((name) => `specs/${name}.allium`);
const SPECS = ['specs/README.md', ...ALLIUM_SPECS];
const REQUIRED_RULES = [
	'**',
	...GUIDES.flatMap((name) => [`!/${name}`, `**/${name}`]),
	...['docs', 'plans'].flatMap((name) => [`!/${name}/*.md`, `!/${name}/**/*.md`]),
	`/${LOCAL_NETWORK}`,
	`/${BACKGROUND}/**`,
	...['!/frontend/', '/frontend/**', '!/frontend/README.md'],
	...['**/.*', '**/.*/**', '**/local_only/**'],
	...['**/*.db', '**/*-pre-migration.db*', '**/*.sqlite*'],
	...SPECS.map((name) => `!/${name}`)
];

const statOf = (file: string) => lstatSync(file, { throwIfNoEntry: false });
const isHidden = (name: string) => name.split('/').some((part) => part.startsWith('.'));
const isPrivate = (name: string) => isHidden(name) || name.split('/').includes('local_only');

type Entry = { name: string; kind: 'file' | 'directory' | 'other' };

/** Everything below `folder`, by path from `base`. A symlink is an error; none is followed. */
function walk(base: string, folder: string, what: 'source' | 'output'): Entry[] {
	const stat = statOf(path.join(base, folder));
	if (!stat) return [];
	if (stat.isSymbolicLink()) throw Error(`Refusing to follow ${what} symlink: ${folder || base}`);
	if (!stat.isDirectory()) throw Error(`Expected a ${what} directory: ${folder || base}`);
	return readdirSync(path.join(base, folder), { withFileTypes: true }).flatMap((entry): Entry[] => {
		const name = path.join(folder, entry.name);
		if (entry.isSymbolicLink()) throw Error(`Refusing to follow ${what} symlink: ${name}`);
		if (entry.isDirectory()) return [{ name, kind: 'directory' }, ...walk(base, name, what)];
		return [{ name, kind: entry.isFile() ? 'file' : 'other' }];
	});
}

/** True for a regular file, false if it is missing. Anything else is an error. */
function isSource(root: string, name: string): boolean {
	const folder = path.dirname(name);
	if (folder !== '.' && statOf(path.join(root, folder))?.isSymbolicLink())
		throw Error(`Refusing to follow source symlink: ${folder}/`);
	const stat = statOf(path.join(root, name));
	if (stat?.isSymbolicLink()) throw Error(`Refusing to follow source symlink: ${name}`);
	if (stat && !stat.isFile()) throw Error(`Expected a regular source file: ${name}`);
	return stat !== undefined;
}

/** The files that the preview may show. */
export function eligibleSources(root: string): string[] {
	const named = [...GUIDES, 'frontend/README.md', ...SPECS].filter((name) => isSource(root, name));
	const pages = ['docs', 'plans']
		.flatMap((folder) => walk(root, folder, 'source'))
		.filter(({ name }) => name.endsWith('.md'))
		.map(({ name, kind }) => {
			if (kind === 'other') throw Error(`Expected a regular source file: ${name}`);
			return { name, kind };
		})
		.filter(
			({ name, kind }) =>
				kind === 'file' &&
				!isPrivate(name) &&
				!GUIDES.includes(path.basename(name)) &&
				name !== LOCAL_NETWORK &&
				!name.startsWith(`${BACKGROUND}/`)
		)
		.map(({ name }) => name);
	return [...named, ...pages].sort();
}

/** The pages and folders (with a final slash) that get a redirect to the notice. */
export function excludedRoutes(root: string): string[] {
	const background = walk(root, BACKGROUND, 'source')
		.filter(({ name }) => !isPrivate(name))
		.flatMap(({ name, kind }) => {
			if (kind === 'directory') return [`${name}/`];
			return kind === 'file' && /\.md$/i.test(name) ? [name] : [];
		});
	return [
		...(isSource(root, LOCAL_NETWORK) ? [LOCAL_NETWORK] : []),
		...(existsSync(path.join(root, BACKGROUND)) ? [`${BACKGROUND}/`] : []),
		...background
	].sort();
}

type Config = TomlTable & { project: TomlTable };

function loadConfig(root: string): Config {
	const config = parseToml(readFileSync(path.join(root, 'zensical.toml'), 'utf8')) as Config;
	const { docs_dir, site_dir, exclude_docs } = config.project;
	if (docs_dir !== '.') throw Error('This tool only builds from the root docs directory');
	if (site_dir !== 'site') throw Error('This tool only builds the root site/ directory');
	const lines = typeof exclude_docs === 'string' ? exclude_docs.split('\n') : exclude_docs;
	if (!Array.isArray(lines) || !lines.every((line) => typeof line === 'string'))
		throw Error('project.exclude_docs must be a string or a list of patterns');
	const rules = lines.map((line) => line.trim()).filter(Boolean);
	const unrooted = rules.filter((rule) => rule.startsWith('!') && !rule.startsWith('!/'));
	if (unrooted.length)
		throw Error(`exclude_docs re-inclusions must be rooted at docs_dir: ${unrooted.join(', ')}`);
	const missing = REQUIRED_RULES.filter((rule) => !rules.includes(rule));
	if (missing.length)
		throw Error(`zensical.toml misses required privacy rules: ${missing.join(', ')}`);
	return config;
}

/** Give `use` a new private folder in the project, and remove only that folder afterwards. */
export function withScratch<T>(root: string, use: (scratch: string) => T): T {
	const scratch = mkdtempSync(path.join(root, '.docs-site-build-'));
	const { dev, ino } = lstatSync(scratch);
	try {
		return use(scratch);
	} finally {
		const now = statOf(scratch);
		if (!now?.isDirectory() || now.dev !== dev || now.ino !== ino)
			console.error(`Refusing to clean a changed docs build directory: ${scratch}`);
		else rmSync(scratch, { recursive: true }); // Removes links, not their targets.
	}
}

export function linkSources(root: string, staging: string, sources: string[]): void {
	for (const name of sources) {
		if (!isSource(root, name)) throw Error(`Source disappeared during staging: ${name}`);
		const link = path.join(staging, name);
		mkdirSync(path.dirname(link), { recursive: true });
		symlinkSync(realpathSync(path.join(root, name)), link);
	}
}

type Owner = { version: 1; files: Record<string, string>; directories: string[] };

function describeOutput(site: string): Owner {
	const entries = walk(site, '', 'output').filter(({ name }) => name !== OWNER_FILE);
	const files: Owner['files'] = {};
	const directories: string[] = [];
	for (const { name, kind } of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
		if (isHidden(name)) throw Error(`Output contains a hidden path: ${name}`);
		if (kind === 'other') throw Error(`Output contains a non-regular file: ${name}`);
		if (kind === 'directory') directories.push(name);
		else
			files[name] = createHash('sha256')
				.update(readFileSync(path.join(site, name)))
				.digest('hex');
	}
	return { version: 1, files, directories };
}

/** Stop unless site/ is missing or holds exactly what this tool wrote. */
export function checkOwnership(site: string): void {
	const actual = describeOutput(site);
	if (!existsSync(site)) return;
	const ownerFile = path.join(site, OWNER_FILE);
	if (!existsSync(ownerFile)) throw Error('Refusing to replace an unowned site/ directory');
	let owner: Partial<Owner> | null;
	try {
		owner = JSON.parse(readFileSync(ownerFile, 'utf8'));
	} catch (error) {
		throw Error('site/ has an invalid ownership record', { cause: error });
	}
	if (owner?.version !== 1 || !owner.files || !Array.isArray(owner.directories))
		throw Error('site/ has an invalid ownership record');
	const { files, directories } = owner;
	const same = (a: string[], b: string[]) =>
		JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
	if (!same(Object.keys(actual.files), Object.keys(files)))
		throw Error('site/ contains unowned or missing files');
	const modified = Object.keys(files).filter((name) => files[name] !== actual.files[name]);
	if (modified.length) throw Error(`site/ was modified outside this tool: ${modified.join(', ')}`);
	if (!same(actual.directories, directories))
		throw Error('site/ contains unowned or missing directories');
}

/** Put the new site in place. The old one comes back if that fails. */
function install(generated: string, site: string): void {
	writeFileSync(path.join(generated, OWNER_FILE), JSON.stringify(describeOutput(generated)) + '\n');
	if (!existsSync(site)) return renameSync(generated, site);
	const parent = mkdtempSync(path.join(path.dirname(site), '.site-backup-'));
	const previous = path.join(parent, 'site');
	try {
		renameSync(site, previous);
		try {
			renameSync(generated, site);
		} catch (error) {
			renameSync(previous, site);
			throw error;
		}
		try {
			checkOwnership(previous);
			rmSync(previous, { recursive: true });
		} catch (error) {
			throw Error(`New preview installed; previous output kept at ${previous}`, { cause: error });
		}
	} finally {
		if (!readdirSync(parent).length) rmdirSync(parent);
	}
}

/** The generated page of a Markdown source, or of a folder (with a final slash). */
function pageOf(source: string): string {
	const { dir, name } = path.parse(source);
	const isIndex = !source.endsWith('/') && ['README', 'index'].includes(name);
	return path.join(dir, isIndex ? '' : name, 'index.html');
}

export function redirectHtml(from: string, to: string): string {
	const url =
		path
			.relative(path.dirname(from), path.dirname(to))
			.split(path.sep)
			.map(encodeURIComponent)
			.join('/') + '/';
	return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta http-equiv="refresh" content="0; url=${url}">
  <link rel="canonical" href="${url}">
  <title>Preview exclusions</title>
  <script>window.location.replace(${JSON.stringify(url)});</script>
</head>
<body>
  <p>This source is not included in the local preview. See the
  <a href="${url}">preview exclusions notice</a>.</p>
</body>
</html>
`;
}

/** Returns the redirect pages, by path from `site`. */
function writeRedirects(site: string, routes: string[]): Set<string> {
	const notice = pageOf(NOTICE);
	if (!existsSync(path.join(site, notice)))
		throw Error(`Redirect target ${NOTICE} was not generated`);
	return new Set(
		routes.map((route) => {
			const page = pageOf(route);
			mkdirSync(path.dirname(path.join(site, page)), { recursive: true });
			writeFileSync(path.join(site, page), redirectHtml(page, notice));
			return page;
		})
	);
}

function checkFiles(files: string[]): void {
	const allowed = ['404.html', 'search.json', 'sitemap.xml', ...ALLIUM_SPECS];
	for (const name of files) {
		const isPage = path.basename(name) === 'index.html';
		if (!isPage && !name.startsWith('assets/') && !allowed.includes(name))
			throw Error(`Unapproved file appears in the generated site: ${name}`);
	}
}

/** Returns the page routes in the search index, after a check of each one. */
function searchRoutes(site: string, excluded: string[]): Set<string> {
	const file = path.join(site, 'search.json');
	if (!existsSync(file)) throw Error('Zensical did not generate search.json');
	const { items } = JSON.parse(readFileSync(file, 'utf8')) as { items: { location: string }[] };
	const routes = new Set(
		items.map(({ location }) => location.split('#')[0].replace(/^\/+|\/+$/g, ''))
	);
	const hidden = excluded.map((source) => path.dirname(pageOf(source)));
	for (const route of routes) {
		if (route.split('/').includes('..'))
			throw Error(`Search index route escapes the source inventory: ${route}`);
		if (isHidden(route)) throw Error(`Hidden source route appears in the search index: ${route}`);
		const known = ['', 'AGENTS', 'ARCHITECTURE', 'frontend', 'specs'].includes(route);
		if (!known && !/^(docs|plans)(\/|$)/.test(route))
			throw Error(`Unapproved source route appears in the search index: ${route}`);
		if (hidden.some((page) => route === page || route.startsWith(`${page}/`)))
			throw Error(`Excluded route appears in the search index: ${route}`);
	}
	return routes;
}

type Page = { hrefs: string[]; ids: Set<string> };

function readPages(site: string, names: string[]): Map<string, Page> {
	const window = new Window();
	const parser = new window.DOMParser();
	const pages = new Map(
		names.map((name) => {
			const html = readFileSync(path.join(site, name), 'utf8');
			const document = parser.parseFromString(html, 'text/html');
			const values = (selector: string, attribute: string) =>
				[...document.querySelectorAll(selector)].map((item) => item.getAttribute(attribute) ?? '');
			const ids = new Set([...values('[id]', 'id'), ...values('a[name]', 'name')]);
			return [name, { hrefs: values('a[href]', 'href'), ids }];
		})
	);
	void window.happyDOM.close();
	return pages;
}

/** Check every local link and anchor. Returns the number of links. */
function checkLinks(files: string[], pages: Map<string, Page>, redirects: Set<string>): number {
	const origin = 'http://local.site';
	let count = 0;
	for (const [name, { hrefs }] of pages) {
		for (const href of hrefs) {
			const url = new URL(href, `${origin}/${name.replace(/index\.html$/, '')}`);
			if (url.origin !== origin) continue;
			count++;
			const route = decodeURIComponent(url.pathname).slice(1);
			const target = path.extname(route) ? route : path.join(route, 'index.html');
			if (!files.includes(target)) throw Error(`Broken generated link in ${name}: ${href}`);
			const anchor = decodeURIComponent(url.hash.slice(1));
			// A redirect goes to the notice, so the anchors of the excluded page do not matter.
			if (anchor && !redirects.has(target) && pages.get(target)?.ids.has(anchor) === false)
				throw Error(`Broken generated anchor in ${name}: ${href}`);
		}
	}
	return count;
}

/** Check that the site shows only approved sources and has no broken links. */
export function validateSite(
	site: string,
	excluded: string[] = [],
	redirects = new Set<string>()
): number {
	const files = Object.keys(describeOutput(site).files);
	checkFiles(files);
	const routes = searchRoutes(site, excluded);
	const names = files.filter((name) => name.endsWith('.html'));
	const shown = names
		.filter((name) => name !== '404.html' && !redirects.has(name))
		.map((name) => path.dirname(name).replace(/^\.$/, ''));
	const unindexed = shown.filter((route) => !routes.has(route));
	const missing = [...routes].filter((route) => !shown.includes(route));
	if (unindexed.length || missing.length)
		throw Error(
			`Generated pages differ from the search index: unindexed=${unindexed}, missing=${missing}`
		);
	return checkLinks(files, readPages(site, names), redirects);
}

type Generate = (configFile: string, root: string) => void;
const runZensical: Generate = (configFile, root) => {
	const args = [ZENSICAL, 'build', '--config-file', configFile];
	const { error, status, stdout, stderr } = spawnSync('uvx', args, { cwd: root, encoding: 'utf8' });
	if (error) throw Error('Install uv first; its `uvx` command runs Zensical.', { cause: error });
	// It warns about every link to an excluded page. The checks below find the real mistakes.
	if (status !== 0) throw Error(`Zensical failed:\n${stdout}${stderr}`);
};

export function buildSite(folder: string, generate = runZensical, validate = validateSite) {
	const root = realpathSync(folder);
	const site = path.join(root, 'site');
	const config = loadConfig(root);
	checkOwnership(site);
	const sources = eligibleSources(root);
	const excluded = excludedRoutes(root);
	return withScratch(root, (scratch) => {
		linkSources(root, scratch, sources);
		const configFile = path.join(scratch, 'zensical.toml');
		const project = { ...config.project, docs_dir: '.', site_dir: 'output' };
		writeFileSync(configFile, stringifyToml({ ...config, project }));
		generate(configFile, root);
		const generated = path.join(scratch, 'output');
		describeOutput(generated); // Refuses symlinks before anything is written there.
		const redirects = writeRedirects(generated, excluded);
		const links = validate(generated, excluded, redirects);
		install(generated, site);
		return { redirects: redirects.size, links };
	});
}

function serve(site: string): void {
	const server = Bun.serve({
		hostname: '127.0.0.1',
		port: 8000,
		async fetch(request) {
			const name = decodeURIComponent(new URL(request.url).pathname);
			const target = path.join(site, name.endsWith('/') ? `${name}index.html` : name);
			const file = Bun.file(target);
			if (target.startsWith(site + path.sep) && (await file.exists())) return new Response(file);
			return new Response('Not found', { status: 404 });
		}
	});
	console.log(`Preview: ${server.url}  Stop with Ctrl+C.`);
}

if (import.meta.main) {
	const { redirects, links } = buildSite(ROOT);
	console.log(`Checked ${redirects} redirects and ${links} generated local links.`);
	if (process.argv.includes('--serve')) serve(path.join(ROOT, 'site'));
}

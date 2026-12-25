/** Copy the published Markdown to src/content/docs, with links that work on the site. */
import {
	cpSync,
	existsSync,
	mkdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync
} from 'node:fs';
import path from 'node:path';
import { BASE, GROUPS, HOME, slug } from './pages';

const ROOT = path.resolve(import.meta.dir, '..');
const OUT = path.join(import.meta.dir, 'src/content/docs');
const PUBLIC = path.join(import.meta.dir, 'public');
const GITHUB = 'https://github.com/MrAldrin/list_app';
const sources = [HOME, ...GROUPS.flatMap((group) => group.pages.map((page) => page.source))];

function siteLink(from: string, link: string): string {
	if (/^([a-z]+:|#)/.test(link)) return link;
	const [file = '', anchor] = link.split('#');
	const target = path.posix.join(path.posix.dirname(from), file);
	const hash = anchor ? `#${anchor}` : '';
	if (sources.includes(target))
		return `${BASE}/${target === HOME ? '' : `${slug(target)}/`}${hash}`;
	const full = path.join(ROOT, target);
	if (!existsSync(full)) throw Error(`${from} links to a missing file: ${link}`);
	return `${GITHUB}/${statSync(full).isDirectory() ? 'tree' : 'blob'}/main/${target}${hash}`;
}

function convert(source: string): string {
	const text = readFileSync(path.join(ROOT, source), 'utf8');
	const [, title, body] = /^# (.+)\n([\s\S]*)$/.exec(text) ?? [];
	if (!title || !body) throw Error(`${source} must start with a # heading`);
	// Odd parts are code blocks: leave them alone.
	const parts = body.split(/^( *```[\s\S]*?^ *```)$/m);
	const linked = parts.map((part, index) =>
		index % 2
			? part
			: part.replace(/\]\(([^)\s]+)\)/g, (_, link: string) => `](${siteLink(source, link)})`)
	);
	const front = { title, editUrl: `${GITHUB}/edit/main/${source}` };
	const lines = Object.entries(front).map(([key, value]) => `${key}: ${JSON.stringify(value)}`);
	return `---\n${lines.join('\n')}\n---\n${linked.join('')}`;
}

for (const folder of [OUT, PUBLIC]) {
	rmSync(folder, { recursive: true, force: true });
	mkdirSync(folder, { recursive: true });
}
for (const source of sources) writeFileSync(path.join(OUT, `${slug(source)}.md`), convert(source));
cpSync(path.join(ROOT, 'frontend/install/icon.svg'), path.join(PUBLIC, 'favicon.svg'));
console.log(`Copied ${sources.length} pages.`);

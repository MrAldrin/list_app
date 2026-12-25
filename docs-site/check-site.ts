/** Check the built site: every internal link and anchor works, and nothing private is in it. */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { BASE } from './pages';

const DIST = path.join(import.meta.dir, 'dist');
const ORIGIN = 'https://docs.invalid';
// Addresses on the private network. Documentation uses placeholders instead.
const PRIVATE = /\b100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+\b|\b[\w-]+\.ts\.net\b/;

const anchors = new Map<string, Set<string>>();
const links: { from: string; target: URL }[] = [];
const problems: string[] = [];
for (const file of new Bun.Glob('**/*.html').scanSync(DIST)) {
	const from = `${BASE}/${file.replace(/index\.html$/, '')}`;
	const ids = new Set<string>();
	anchors.set(from, ids);
	const html = await Bun.file(path.join(DIST, file)).text();
	const found = PRIVATE.exec(html);
	if (found) problems.push(`${from} contains a private address: ${found[0]}`);
	const add = (link: string | null) => {
		if (!link) return;
		const target = new URL(link, ORIGIN + from);
		if (target.origin === ORIGIN) links.push({ from, target });
	};
	await new HTMLRewriter()
		.on('[id]', { element: (el) => void ids.add(el.getAttribute('id') ?? '') })
		.on('[href]', { element: (el) => add(el.getAttribute('href')) })
		.on('[src]', { element: (el) => add(el.getAttribute('src')) })
		.transform(new Response(html))
		.text();
}
for (const { from, target } of links) {
	const ids = anchors.get(target.pathname);
	const works = ids
		? !target.hash || ids.has(decodeURIComponent(target.hash.slice(1)))
		: target.pathname.startsWith(`${BASE}/`) &&
			existsSync(path.join(DIST, target.pathname.slice(BASE.length)));
	if (!works) problems.push(`${from} links to missing ${target.pathname}${target.hash}`);
}
if (!links.length) problems.push('No links found: is the site built?');
if (problems.length) {
	console.error([...new Set(problems)].join('\n'));
	process.exit(1);
}
console.log(`Checked ${links.length} links on ${anchors.size} pages.`);

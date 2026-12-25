/** Publish the newest accepted docs. The accept and deploy scripts start this in the background. */
import { $ } from 'bun';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

// `integration` holds the newest accepted work. Use `main` only if `integration` is behind it.
const NEWEST = 'coalesce(present(integration) & main::, main)';
// A clean copy, so open edits in this workspace are never published.
const copy = mkdtempSync(path.join(tmpdir(), 'listr-docs-'));
try {
	const commit = (
		await $`jj --no-pager log --no-graph -r ${process.argv[2] ?? NEWEST} -T commit_id`.text()
	).trim();
	const git = (await $`jj git root`.text()).trim();
	console.log(`${new Date().toISOString()} Publishing the docs of ${commit}`);
	await $`git --git-dir=${git} archive --output=${copy}/docs.tar ${commit}`;
	await $`tar -xf docs.tar`.cwd(copy);
	const site = path.join(copy, 'docs-site');
	await $`bun install --frozen-lockfile`.cwd(site);
	await $`bun run publish`.cwd(site);
} catch (error) {
	console.error('FAILED:', error);
	await $`notify-send -u critical "ListR docs were not published" "The app deploy is not affected. See ~/.local/share/list_app/docs-publish.log"`.nothrow();
	process.exitCode = 1;
} finally {
	rmSync(copy, { recursive: true, force: true });
}

/** Move `integration` to accepted work, then publish the docs. Needs the owner's approval: docs/scope.md. */
import { runCommand } from './deploy-backup';
import { publishDocs } from './publish-docs';

export function accept([rev, ...rest]: string[], run = runCommand, docs = () => publishDocs()) {
	if (!rev || rev.startsWith('-') || rest.length) throw Error('Usage: accept.ts <revision>');
	const log = ['jj', '--no-pager', 'log', '--no-graph', '-r'];
	const title = run([...log, rev, '-T', 'description.first_line() ++ "\\n"']).trim();
	if (!title) throw Error(`${rev} has no description. Is it an empty working copy? Try ${rev}-`);
	if (title.includes('\n')) throw Error(`${rev} is more than one change`);
	if (run([...log, `main ~ ::(${rev})`, '-T', '"x"']).trim())
		throw Error(`${rev} does not include main`);
	// jj refuses to move a bookmark backwards or sideways.
	run(['jj', 'bookmark', 'set', 'integration', '-r', rev]);
	console.log(`integration is now at: ${title}`);
	docs();
}

if (import.meta.main) {
	try {
		accept(process.argv.slice(2));
	} catch (error) {
		console.error('STOPPED:', error);
		process.exitCode = 1;
	}
}

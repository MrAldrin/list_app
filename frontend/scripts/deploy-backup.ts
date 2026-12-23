// Run from the repository root. The command sent over SSH needs only Bun, not this revision.
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
	chmodSync,
	existsSync,
	mkdirSync,
	readFileSync,
	readdirSync,
	renameSync,
	unlinkSync,
	writeFileSync
} from 'node:fs';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

const snapshot = fileURLToPath(new URL('./backup-snapshot.js', import.meta.url));
const app = 'https://listapp-production-d627.up.railway.app/';
const checks: [string, string[]][] = [
	['Python format', ['uv', 'run', 'ruff', 'format', '--check', '.']],
	['Python lint', ['uv', 'run', 'ruff', 'check', '.']],
	['Python types', ['uv', 'run', 'ty', 'check']],
	['Python tests', ['uv', 'run', 'pytest', '-q']],
	['Frontend lint', ['bun', 'run', '--cwd', 'frontend', 'lint']],
	['Frontend types', ['bun', 'run', '--cwd', 'frontend', 'check']],
	['Frontend tests', ['bun', 'run', '--cwd', 'frontend', 'test:coverage']]
];
const browser: [string, string[]] = [
	'Browser tests',
	['uv', 'run', 'python', 'scripts/run_test_tier.py', 'browser']
];

type Runner = (command: string[]) => string;
export const runCommand: Runner = ([program, ...args]) => {
	const result = spawnSync(program, args, { encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 });
	if (result.error) throw result.error;
	if (result.status !== 0)
		throw Error(`${program} failed: ${result.stderr}${program === 'railway' ? '' : result.stdout}`);
	return result.stdout;
};

export function volume(output: string) {
	const { environment, project, volumes } = JSON.parse(output);
	if (environment !== 'production') throw Error('Linked environment is not production');
	const active = volumes.filter(
		(v: { mountPath: string; deletedAt?: string }) => v.mountPath === '/data' && !v.deletedAt
	);
	if (active.length !== 1 || !active[0].id) throw Error('Expected one volume at /data');
	return { project, id: active[0].id };
}

export function remoteCommand(source = '/data/list.db') {
	const code = readFileSync(snapshot, 'utf8');
	const path = source.replaceAll("'", "'\\''");
	return [
		'railway',
		'ssh',
		'--',
		'sh',
		'-c',
		`DB_SOURCE='${path}' bun --no-env-file - <<'BUN'\n${code}\nBUN`
	];
}

class Sleeping extends Error {}
export function parseBackup(output: string) {
	const lines = output.replaceAll('\r', '').split('\n');
	const prefix = 'BACKUP_RESULT ';
	const result = lines.findLast((line) => line.startsWith(prefix));
	if (!result) {
		if (output.includes('"account"'))
			throw new Sleeping("railway ssh did not reach the app's container");
		throw Error('Remote backup gave no result');
	}
	const { sha256, size } = JSON.parse(result.slice(prefix.length));
	if (typeof sha256 !== 'string' || !Number.isSafeInteger(size) || size <= 0)
		throw Error('Invalid backup metadata');
	const begin = lines.indexOf('BACKUP_DATA_BEGIN');
	const end = lines.indexOf('BACKUP_DATA_END', begin + 1);
	const encoded = lines.slice(begin + 1, end).join('');
	const data = Buffer.from(encoded, 'base64');
	if (begin < 0 || end <= begin || !data.length || data.toString('base64') !== encoded)
		throw Error('Remote backup data is missing or incomplete');
	return { sha256, size, data };
}

function download(run: Runner, wait: (seconds: number) => void) {
	for (let attempt = 1; ; attempt++) {
		try {
			return parseBackup(run(remoteCommand()));
		} catch (error) {
			if (!(error instanceof Sleeping) || attempt >= 3) throw error;
			console.log(`App not ready; trying again in 5 seconds (${attempt}/2)`);
			wait(5);
		}
	}
}

export function saveCopy(path: string, backup: ReturnType<typeof parseBackup>) {
	writeFileSync(path, backup.data, { mode: 0o600, flag: 'wx' });
	try {
		const data = readFileSync(path);
		if (data.length !== backup.size) throw Error('Size mismatch');
		if (createHash('sha256').update(data).digest('hex') !== backup.sha256)
			throw Error('Checksum mismatch');
		const check = spawnSync('bun', ['--no-env-file', snapshot, '--verify'], {
			env: { ...process.env, DB_SOURCE: path },
			encoding: 'utf8'
		});
		if (check.status !== 0) throw Error(`Local check failed: ${check.error ?? check.stderr}`);
	} catch (error) {
		renameSync(path, path + '.unverified');
		throw error;
	}
}

export function olderBackups(dir: string) {
	return readdirSync(dir)
		.flatMap((name) => {
			const stamp = /^list-.*-(\d{8}T\d{6}Z)-.*\.db$/.exec(name)?.[1];
			return stamp ? [{ stamp, name }] : [];
		})
		.sort((a, b) => b.stamp.localeCompare(a.stamp) || b.name.localeCompare(a.name))
		.slice(2)
		.map(({ name }) => join(dir, name));
}

export function shipping(run: Runner, rev: string) {
	const log = ['jj', 'log', '--no-graph', '-r'];
	const list = run([
		...log,
		`main..(${rev})`,
		'-T',
		'change_id.short() ++ " " ++ description.first_line() ++ "\\n"'
	]);
	if (!list.trim()) throw Error('Nothing to ship');
	if (run([...log, `main ~ ::(${rev})`, '-T', '"x"']).trim())
		throw Error(`main is not an ancestor of ${rev}`);
	return list;
}

function checkTree(run: Runner, rev: string) {
	const diff = run(['jj', 'diff', '--summary', '--from', rev, '--to', '@']);
	const differences = diff.split('\n').filter((line) => line.trim() && !line.endsWith('.md'));
	if (differences.length)
		throw Error(`The working copy differs from ${rev}:\n${differences.join('\n')}`);
}

export function deploy(
	args: string[],
	{
		run = runCommand,
		dir = join(homedir(), '.local/share/list_app/backups'),
		now = new Date(),
		ask = (message: string): string | null => prompt(message),
		wait = (seconds: number) => Bun.sleepSync(seconds * 1000)
	} = {}
) {
	const { values } = parseArgs({
		args,
		options: {
			rev: { type: 'string' },
			'backup-only': { type: 'boolean' },
			'skip-checks': { type: 'boolean' },
			yes: { type: 'boolean' },
			browser: { type: 'boolean' }
		}
	});
	const { rev } = values;
	if (Boolean(rev) === Boolean(values['backup-only']) || (!rev && values.browser))
		throw Error('Choose --backup-only or --rev REV [--browser]');
	function confirmed(question: string) {
		const message = `${question} [y/N] `;
		if (values.yes) {
			console.log(message + 'y');
			return true;
		}
		return ask(message)?.trim().toLowerCase() === 'y';
	}
	if (rev) {
		shipping(run, rev);
		if (values['skip-checks']) console.warn('WARNING: checks skipped (--skip-checks).');
		else {
			checkTree(run, rev);
			for (const [name, command] of values.browser ? [...checks, browser] : checks) {
				console.log(`Check: ${name}`);
				try {
					run(command);
				} catch (error) {
					throw Error(`${name} failed. Nothing was backed up or pushed.\n${error}`, {
						cause: error
					});
				}
			}
		}
	}
	const target = volume(run(['railway', 'volume', 'list', '--json']));
	console.log(`Railway project ${target.project}, environment production, volume ${target.id}`);
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	chmodSync(dir, 0o700);
	const stamp = now
		.toISOString()
		.replace(/[-:]/g, '')
		.replace(/\.\d+Z$/, 'Z');
	const path = join(dir, `list-deploy-${stamp}-${randomBytes(4).toString('hex')}.db`);
	if (existsSync(path)) throw Error(`Refusing to overwrite ${path}`);
	try {
		run([
			'curl',
			'--fail',
			'--silent',
			'--show-error',
			'--output',
			'/dev/null',
			'--max-time',
			'90',
			'--retry',
			'2',
			'--retry-all-errors',
			app
		]);
	} catch (error) {
		throw Error(`Could not wake the app: ${error}`, { cause: error });
	}
	const backup = download(run, wait);
	saveCopy(path, backup);
	console.log(`Backup verified: ${path} (${backup.size} bytes)`);
	const old = olderBackups(dir);
	if (old.length) {
		console.log('Older backups beyond the newest two:', ...old);
		if (confirmed('Delete these?')) for (const file of old) unlinkSync(file);
	}
	if (!rev) return 0;
	console.log(`These changes will go live:`, shipping(run, rev));
	if (!confirmed(`Move main to ${rev} and push?`)) return 1;
	if (!values['skip-checks']) checkTree(run, rev);
	run(['jj', 'bookmark', 'set', 'main', '-r', rev]);
	console.log(run(['jj', 'git', 'push', '-b', 'main']));
	return 0;
}

if (import.meta.main) {
	try {
		process.exitCode = deploy(process.argv.slice(2));
	} catch (error) {
		console.error('STOPPED:', error);
		process.exitCode = 1;
	}
}

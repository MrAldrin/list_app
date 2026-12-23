# Deployment and recovery

Production runs one Bun process on Railway. The SvelteKit server serves the
browser app and the JSON API. It uses one SQLite database on a persistent
volume (storage that survives deployments).

Railway deploys automatically when GitHub `main` changes. Moving the local
`main` bookmark does not deploy until you push it. Treat a push to `main` as a
production deployment and follow the [checklist](#deployment-checklist). For
local setup, see the [README](../README.md).

## Railway plan

Production runs on Railway's Hobby plan. Deploys are allowed at any time. The
workspace has a $10 compute usage limit. Railway stops the app if usage reaches
it. Raise the limit in the workspace's Usage page if that happens.

## Configuration

| Variable | Purpose |
| --- | --- |
| `APP_PASSWORD` | Required admin password for `/admin`. |
| `DB_PATH` | Database file. Production: `/data/list.db`. Bun requires an absolute path to an existing database. |
| `PORT` | Listening port from Railway, default `8080`. In the Bun image, the start command passes it to `LISTR_TS_PORT`. |
| `LISTR_TS_HOST` | Bun listen address. The image sets `0.0.0.0`. The local build defaults to `127.0.0.1`. |
| `LISTR_TS_PROTOCOL_HEADER`, `LISTR_TS_HOST_HEADER` | The Bun image uses Railway's `X-Forwarded-Proto` and `X-Forwarded-Host` to get the public origin. Only expose the image through a trusted proxy. |
| `LISTR_TS_ORIGIN` | Optional fixed Bun origin. It overrides the forwarded headers. Use it for local HTTP tests. Leave it unset on Railway. |

- The app refuses to start with a missing or blank `APP_PASSWORD`. There is no
  password-free mode. Generate the value with the command in the [development guide](development.md#local-setup).
- Changing `APP_PASSWORD` does not change room passwords. Reset those from the
  room controls; a reset logs out everyone using that room.
- Railway uses its service variables, not the local `.env`. The Bun image
  does not load `.env` files.
- The production app password is stored in Bitwarden. Keep secrets, databases
  and backups out of version control and logs.

## Build and startup

The app listens on `0.0.0.0` and Railway's `PORT`. There is no session secret
to set. Room tokens are random and stored hashed; the admin cookie is signed
with a key derived from `APP_PASSWORD` by scrypt.

### Production image

Railway builds the root `Dockerfile`. The default target builds the Bun
server with `bun run build:ts` and starts `build-ts/index.js`. The image keeps
that directory, including its browser assets, and the production packages.
The same runtime runs the backup command supplied over standard input.
Build locally with `podman build --format docker -t listapp-bun-test .`.

For a local Bun test, mount a private folder with a disposable copy of an
already migrated test database. Never mount the original database or backup.
With the copy at `$PWD/local_only/bun-image-test/list.db`:

```bash
podman run --rm -p 127.0.0.1:18080:8080 \
  -v "$PWD/local_only/bun-image-test:/data:Z" -e DB_PATH=/data/list.db \
  -e APP_PASSWORD=test-only -e LISTR_TS_ORIGIN=http://127.0.0.1:18080 \
  listapp-bun-test
```

The image and Railway both check `/healthz`.

### Railway settings to check

Railway must not override the repository. In the service settings:

- The builder shows "Dockerfile — Automatically Detected"; do not change it.
  Leave "Config file path" empty. The build log shows the
  `bun install --frozen-lockfile` step.
- Build command and start command are empty.
- The volume is mounted at `/data`, `DB_PATH=/data/list.db`, one replica.
- Healthcheck path is `/healthz` (set it in the service's Deploy settings).
  It answers 200 while the database answers.
- `APP_PASSWORD` is set.

### Schema migrations

The server does not create databases or apply migrations. Do not deploy
schema changes. The [development tool](../README.md#run-it-yourself)
creates new local databases only. Never use it on a production volume.

## Storage and process limits

- Mount the Railway volume at `/data` and set `DB_PATH=/data/list.db`.
- Bun refuses to
  start if the database is missing. Check the path before a start or restore.
- Run exactly one app instance against the database: no replicas or extra
  workers.
- The SQLite driver enables write-ahead logging (WAL) and sets a five-second
  busy timeout. Do not copy a live database file directly.

## HTTPS and proxy

Use Railway's HTTPS endpoint. The proxy must pass on the public host and the
original `https` scheme. If the app sees HTTPS requests as HTTP, or the wrong
host, remembered room access breaks, because API writes check the origin. Only
trust forwarded headers from the real proxy.

On HTTPS, remembered-room cookies are Secure, HttpOnly and SameSite=Lax. Local
HTTP uses the same cookies without `Secure`, so local testing does not prove
production cookie behavior. See the
[home-screen device checks](home-screen-installation.md).

## Deployment checklist

The app has about five users and every push takes a backup, so deploys are
light. The automated tests are the main check; see the
[risk level](scope.md#risk-level). If something
breaks live, fix forward or [restore](#restoration-and-rollback).

Before deploying:

- [ ] Run relevant tests with `uv run python scripts/select_tests.py` and
  execute its printed commands, or choose matching tiers from the
  [browser-testing guide](browser-testing.md#test-tiers). Run
  `uv run python scripts/run_test_tier.py smoke`. It runs on Chromium only.
  Firefox and WebKit cases (`cross-engine` tier) are not part of the deploy
  gate, so a fault that shows only in those engines can arrive after a deploy.
  A full-browser fallback from selection is feedback, not a deploy blocker.
- [ ] Push with the [deploy backup script](#backup-before-deploying), not by
  hand. Its built-in checks run pytest and frontend checks, then it takes a
  fresh backup and shows the revision being replaced. It does not run the
  change selector or smoke tier.

After deploying:

- [ ] The Railway startup log has no errors.
- [ ] The app opens and an existing list still shows its items.

Device checks: see the [risk level](scope.md#risk-level).

## Backup before deploying

`frontend/scripts/deploy-backup.ts` backs up production to this machine, then pushes
`main`. jj has no hooks and `jj git push` does not run git hooks, so pushing
through this script is how a push gets a fresh backup. Run it from the
repository with Railway linked to production; it stops for any other
environment:

```bash
bun --no-env-file frontend/scripts/deploy-backup.ts --rev <revision>   # checks, backup, push
bun --no-env-file frontend/scripts/deploy-backup.ts --rev <revision> --browser  # also browser tests
bun --no-env-file frontend/scripts/deploy-backup.ts --rev <revision> --yes  # answer "y" to both questions
bun --no-env-file frontend/scripts/deploy-backup.ts --backup-only      # backup, never push
```

1. Pushing only works if `main` is an ancestor of the revision, and the
   working copy must match the revision except for Markdown edits.
2. It runs its built-in checks first (format, lint, types, pytest, frontend
   lint, type check and Vitest coverage). It does not run the change selector or smoke
   tier; complete those parts of the deploy gate above separately. `--browser`
   opts into all browser tests on Chromium and a failure stops that script run,
   but that run is not a deploy requirement. Any built-in check failure stops
   before backup. `--skip-checks` is for emergencies only.
3. It wakes the app with a web request. A sleeping Railway app does not
   answer `railway ssh`. If ssh still reaches Railway's account service
   instead of the app, it waits and tries again a few times.
4. Over `railway ssh`, Bun serializes a read-only SQLite snapshot in the container's temp
   folder (not the volume), checks it, and streams it here as text.
5. It saves the copy to `~/.local/share/list_app/backups/` and checks the size,
   checksum and integrity. Nothing is left in the container.
6. It offers to delete local copies beyond the two newest.
7. It shows the changes that will go live and pushes only after you type `y`.
   `--yes` answers `y` to this question and the one in step 6.

Any failure stops the script before the push. A copy that fails the local
checks is kept as `*.db.unverified` for inspection.

## SQLite-consistent backups

Use the [deploy backup script](#backup-before-deploying) with `--backup-only`.
Its read transaction includes committed changes in the write-ahead log.

- Backups contain private list data and password hashes. Keep the folder
  private.
- Move a copy off the Railway volume. A backup on the same volume is lost with
  it.

Backups happen on each deploy; recurring backups are not set up. Status and
options are in the [backup plan](../plans/backup-options.md).

## Read-only database checks

Run on the mounted volume, or on a backup by changing `DB_PATH`:

```bash
DB_PATH=/data/list.db bun --no-env-file - <<'BUN'
import { Database } from 'bun:sqlite';
using db = new Database(process.env.DB_PATH, { readonly: true });
const integrity = db.query('PRAGMA integrity_check').values();
const violations = db.query('PRAGMA foreign_key_check').all();
console.log({ integrity, violations });
if (integrity.length !== 1 || integrity[0][0] !== 'ok' || violations.length) process.exitCode = 1;
BUN
```

Expected: integrity `ok` and no foreign-key violations. This checks the file's
structure, not that your data is complete; also compare a few rooms and lists.

## Restoration and rollback

1. Stop the app and block automatic restarts and deploys. Make sure nothing is
   using the database.
2. Pick a verified backup and a code revision that matches its schema. Restore
   it to a separate file first and run the read-only checks. Anything changed
   since the backup will be lost.
3. Move the current database and any `-wal`, `-shm` or `-journal` files together
   into a private recovery folder. Never mix old sidecar files with the restored
   database.
4. Copy the backup to `DB_PATH`. Make sure the app can write it and nobody else
   can read it.
5. Start the app, check the logs, rerun the database checks and the
   after-deploy checklist. Keep the recovery files until everything works.

**Rolling back code does not undo a schema change.** Older code may not
understand the newer database. Restore a matching backup instead of starting
incompatible code against your only copy.

The one-time rollback steps for the Svelte deploy are history: see the
[Svelte deploy record](background/svelte-rollback.md).

# Deployment and recovery

Production is one Bun process on Railway, with one SQLite database and a folder
of [pictures](item-pictures.md) on a volume (storage that survives deployments).

**Pushing `main` to GitHub deploys to production.** Always push with the
[deploy script](#backup-before-deploying), which makes a backup first.

## Deployment checklist

The app has about five users, and every push makes a backup, so deploys are
light. If something breaks, fix it and deploy again, or
[restore a backup](#restoration-and-rollback).

Before:

- [ ] Run the relevant tests. `bun run --cwd frontend test:select` prints the
  commands, or choose a [test tier](browser-testing.md#test-tiers).
- [ ] Run `bun run --cwd frontend test:tier smoke`.
- [ ] Push with the [deploy script](#backup-before-deploying).

After:

- [ ] The Railway log has no errors.
- [ ] The app opens, and an existing list still shows its items.

Firefox and WebKit tests are not required, so a fault in those browsers can show
up after a deploy. For device checks, see the [risk level](scope.md#risk-level).

## Backup before deploying

Run the script from the repository, with Railway linked to production:

```bash
bun --no-env-file frontend/scripts/deploy-backup.ts --rev <revision>
```

It stops before the push if any step fails:

1. Checks that `main` is an ancestor of the revision, and that your files match it
   (Markdown may differ).
2. Runs format, lint, type and Vitest coverage checks. It does not run the smoke
   tests.
3. Wakes the app, copies the database here over `railway ssh`, and checks the copy.
   Backups are in `~/.local/share/list_app/backups/`. It also downloads new
   pictures to `pictures/` there. All backups share that folder, and the script never
   deletes from it.
4. Offers to delete all but the two newest backups.
5. Shows what will go live, and pushes after you type `y`.
6. Starts a background job that publishes the
   [documentation site](development.md#documentation-site). The deploy does not wait
   for it, and a docs fault does not affect the app.

| Option | Effect |
| --- | --- |
| `--yes` | Answers `y` to both questions. |
| `--browser` | Also runs all browser tests on Chromium. |
| `--backup-only` | Makes a backup and never pushes. |
| `--skip-checks` | Skips step 2. For emergencies only. |

A copy that fails its checks is kept as `*.db.unverified`.

## SQLite-consistent backups

Use the script with `--backup-only`. It includes changes that SQLite has not yet
written to the main file. Never copy a live database file directly.

Backups hold private lists, pictures and password hashes. Keep the folder private, and keep
a copy outside the Railway volume. There are no scheduled backups
([options](../plans/backup-options.md)).

## Configuration

| Variable | Purpose |
| --- | --- |
| `APP_PASSWORD` | Admin password. The app does not start without it. |
| `DB_PATH` | Absolute path of an existing database. Production: `/data/list.db`. |
| `PORT` | Port from Railway, default `8080`. The image passes it to `LISTR_TS_PORT`. |
| `LISTR_TS_HOST` | Listen address. `0.0.0.0` in the image, `127.0.0.1` locally. |
| `LISTR_TS_PROTOCOL_HEADER`, `LISTR_TS_HOST_HEADER` | The headers that carry the public address. The image uses Railway's `X-Forwarded-Proto` and `X-Forwarded-Host`. |
| `LISTR_TS_ORIGIN` | A fixed address for local HTTP tests. Leave it unset on Railway. |

- Production uses Railway's variables, not `.env`.
- Changing `APP_PASSWORD` signs out admins. It does not change room passwords.
- The production password is in Bitwarden. Keep secrets out of version control and
  logs.

### Railway settings to check

- The builder is "Dockerfile — Automatically Detected".
- "Config file path", build command and start command are empty.
- The volume is mounted at `/data`, and there is one replica.
- The healthcheck path is `/healthz`. It answers 200 while the database works.
- `APP_PASSWORD` and `DB_PATH=/data/list.db` are set.

The Hobby plan has a $10 usage limit. Railway stops the app at the limit. Raise it
on the workspace's Usage page.

### HTTPS and proxy

Use Railway's HTTPS address. The proxy must pass on the public host and the
`https` scheme. If it does not, sign-in and other writes fail, because the server
checks where they come from. Trust those headers only from the real proxy.

Local HTTP uses cookies without `Secure`, so it does not prove how production
cookies behave.

## Storage and process limits

- Run exactly one app instance against the database.
- The server never creates the database. It refuses to start if the file is missing.
  It changes the structure only through [migrations](#schema-migrations).
- The database uses write-ahead logging (WAL) and waits up to five seconds when it
  is busy.

### Schema migrations

The schema is the layout of the database: its tables, columns and triggers. A
migration is SQL that changes the layout and keeps the data.

The server applies missing migrations when it starts, before it answers any
request. It applies all of them or none. If one fails, the database stays as it
was and the server does not start. The version number is SQLite's
`user_version`; the startup log shows it as `schemaVersion`.

To change the schema, append one SQL text to `migrations` in
`frontend/src/lib/server/database.ts`:

```ts
const migrations: readonly string[] = [
	// 20: item categories
	`ALTER TABLE items ADD COLUMN category TEXT`
];
```

- Never edit or remove a migration that is live. Add a new one.
- Do not edit `frontend/scripts/schema.sql`. New local databases start from it and
  then get the same migrations.
- Do not write `BEGIN`, `COMMIT` or `PRAGMA` in a migration.
- A rebuilt table loses its [triggers](change-tracking.md#rules-for-code).
- Before the deploy, start the server on a copy of a verified backup.
- An older server refuses a newer database. After a migration is live, fix a
  problem with a new deploy, or restore the backup that the deploy made. A restore
  loses the changes that people made after the backup.

The [database command](../README.md#run-it-yourself) makes new local databases
only. Never use it on production.

### Production image

Railway builds the root `Dockerfile`. To try the image locally, put a **copy** of a
test database in `local_only/bun-image-test/list.db`. Never use the original or a
backup:

```bash
podman build --format docker -t listapp-bun-test .
podman run --rm -p 127.0.0.1:18080:8080 \
  -v "$PWD/local_only/bun-image-test:/data:Z" -e DB_PATH=/data/list.db \
  -e APP_PASSWORD=test-only -e LISTR_TS_ORIGIN=http://127.0.0.1:18080 \
  listapp-bun-test
```

## Restoration and rollback

1. Stop the app, and block restarts and deploys.
2. Choose a backup and a code revision that fits its structure. Restore the backup
   to a separate file and [check it](#read-only-database-checks). Changes made
   after the backup will be lost.
3. Move the current database and its `-wal`, `-shm` and `-journal` files together
   to a private folder. Never mix them with the restored file.
4. Copy the backup to `DB_PATH`. Only the app may read and write it.
5. If the picture files are lost too, copy the backup's `pictures/` files to
   `/data/list-pictures/items/`. The app removes the ones it does not need.
6. Start the app. Check the log, the database and the "After" list above. Keep the
   old files until everything works.

**Rolling back code does not undo a database change.** Restore a matching backup
instead of starting old code on a newer database.

### Read-only database checks

Run this on the volume, or change `DB_PATH` to check a backup:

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

Expect `ok` and no violations. This checks the file, not that your data is
complete. Also look at a few rooms and lists.

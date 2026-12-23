# Development guide

How to run, develop and test ListR on your own computer. The
[README](../README.md) introduces the app.

Scope and approval rules: [scope](scope.md). Task status lives in local
[Beads](beads.md); the [backlog entry point](../plans/backlog.md#current-focus)
links the agenda. Native Ready does not approve work.

## Local setup

Install [uv](https://docs.astral.sh/uv/getting-started/installation/) and use
Python 3.13 or newer. For the frontend, use Node 24 via
[fnm](https://github.com/Schniz/fnm), plus Bun for package installation and
Vite builds. Use the Bun version and setup in the
[frontend guide](../frontend/README.md#setup).
From the repository root:

```bash
uv sync
cp .env.example .env
(cd frontend && fnm use && bun install --frozen-lockfile)
```

If you already have a `.env`, keep it instead of running the copy command.
Edit `.env` and replace the required placeholder. Generate a random value
with:

```bash
uv run python -c 'import secrets; print(secrets.token_urlsafe(32))'
```

- `APP_PASSWORD`: admin password and initial password for the default `Home` room.
  Changing it later does not change existing room passwords.
- `.env` is ignored by version control. Never commit passwords, keys, or databases.

### New jj workspace

A jj workspace gets its own copy of tracked files only. Ignored files such as
`.env`, `list.db` and `.venv` are not copied:

- `.env`: share the main workspace's file with a symlink. From the new workspace:

  ```bash
  ln -s ../list_app/.env .env
  ```

- `.venv`: `uv` creates it on the first `uv run`.
- `frontend/node_modules`: run `bun install --frozen-lockfile` in `frontend/`.
  `frontend/build-ts/` is also not copied; build it again (see below).
- Keep a separate test database in `local_only/`. Never share a live database.

Testing on a phone before deploying is optional and rarely needed; see
[phone testing](local-network-testing.md).

## Start the app

Follow the [quick start](../README.md#run-it-yourself). The database tool
requires an absolute path and refuses to overwrite an existing file. To
restart the server, repeat only the last command. Admin access does not
grant room access. Use `LISTR_TS_PORT` to change the local port.

## Develop the frontend

For live browser edits, keep the Bun server on port 8080 and run
`bun run dev` in `frontend/`. Open <http://localhost:5173/>.
Setup and checks: [frontend guide](../frontend/README.md).

To try the built app on a phone with a test database, run
`uv run python scripts/serve_svelte_local.py`
([phone testing](local-network-testing.md)).

## Tests and code checks

```bash
uv run pytest -q
```

Follow the [app](../AGENTS.md#app-quality-checks) and [Python](../AGENTS.md#python-quality-checks) check rules.

Tests provide their own credentials and databases; they do not need your real
passwords. Tests run across 8 worker processes by default. Production
password-hashing settings remain unchanged.

Override the worker count on smaller machines, or run serially for debugging:

```bash
uv run pytest -q -n 2  # Two workers
uv run pytest -q -n 0  # Serial (also use this with --pdb)
```

Real-browser tests (Chromium, Firefox and WebKit) are a separate suite. Setup,
commands, coverage and diagnostics: [browser testing](browser-testing.md).

## Behavior specs

The [Allium specs](../specs/README.md) describe the app's behavior and show how
to check it.

## Documentation preview (local only)

Zensical builds the maintained Markdown directly, including the root
`ARCHITECTURE.md`; there is no second architecture copy. Install the development
dependencies with `uv sync`, then build and serve the static preview from the
repository root:

```bash
uv run python scripts/build_docs_site.py
python3 -m http.server --bind 127.0.0.1 --directory site 8000
```

Open <http://127.0.0.1:8000/>. Stop the local server with Ctrl-C. The build
wrapper makes a temporary staging tree of individual file symlinks to the
allowed maintained documentation sources. It builds the site from that tree.
It does not copy or move the maintained source files. The wrapper rejects unsafe
source/output paths and symlinks. It discovers excluded pages, writes
fragment-free redirects, and checks generated links. Treat `zensical.toml` as
trusted project code; its exclusions are not a security boundary. Review
generated output after changing preview configuration or source files. The
`site/` directory is ignored. The preview excludes
`docs/local-network-testing.md` and all of `docs/background/`; source files stay
unchanged. Links to excluded pages redirect to a site-specific exclusions
notice. Other operational guides and planning proposals remain included. This
local preview is not approval to publish or expose the site. See the hub for
content and privacy limits.

The preview is a manual snapshot. After you edit documentation or its
configuration, rerun `uv run python scripts/build_docs_site.py` and reload the
browser page. The local HTTP server does not watch maintained sources or rebuild
the preview automatically.

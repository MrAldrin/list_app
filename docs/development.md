# Development guide

How to run, change and check ListR on your own computer.

## Local setup

You need Node 24, for example through [fnm](https://github.com/Schniz/fnm), and
[Bun](https://bun.sh). The [frontend guide](../frontend/README.md#setup) names the
exact Bun version. From the repository root:

```bash
cp .env.example .env
(cd frontend && fnm use && bun install --frozen-lockfile)
```

Skip the copy if you already have a `.env`. Then replace the placeholder for
`APP_PASSWORD` in it. This makes a random value:

```bash
openssl rand -base64 32
```

`APP_PASSWORD` is the admin password. It is also the first password of the default
`Home` room. Changing it later does not change room passwords. Never commit
passwords, keys or databases.

Then follow the [quick start](../README.md#run-it-yourself) to create a database
and start the app. To restart the server, repeat only its last command.

### New jj workspace

A new workspace gets tracked files only. Set up the rest yourself:

- **`.env`:** link to the main workspace's file, from the new workspace:

  ```bash
  ln -s ../list_app/.env .env
  ```

- **Packages and build:** run `bun install --frozen-lockfile` and
  `bun run build:ts` in `frontend/`.
- **Database:** make a separate one in `local_only/`. Never share a live database.

## Change the app

Keep the Bun server running on port 8080 and run `bun run dev` in `frontend/`.
Open <http://localhost:5173/>. The browser updates as you edit. After a change to
server code, build and restart the server.

- To use the app on a real phone, see [phone testing](local-network-testing.md).
- After a change to `frontend/install/icon.svg`, run `bun run icons`.
- The [Allium specs](../specs/README.md) describe the intended behavior.

## Check the app

```bash
cd frontend
bun run test           # app, server and tool tests
bun run test:coverage  # the same, with the coverage limits
bun run lint
bun run check          # types
```

The tests make their own passwords and databases. All checks are listed in the
[frontend guide](../frontend/README.md#checks). [Testing](testing.md) explains
which ones to run.

## Documentation site

The site is built from the Markdown files in this repository with
[Astro Starlight](https://starlight.astro.build/). `docs-site/pages.ts` lists the
published pages. Other files, such as plans and agent rules, are never published.
Links to them go to GitHub. Never put private addresses or passwords in any file.

```bash
cd docs-site
bun install --frozen-lockfile
bun run dev      # live preview
bun run build    # build, then check every link
bun run publish  # build, check and copy to the home server
```

After you edit a page, run `bun run dev` again to load the change. Search works
only after `bun run build`; `bun run preview` shows that version.

The site is published at `/listr-docs/` on the home server, for devices on the
private network only. The previous version stays there as `listr-docs.previous`.

The newest accepted docs are published in the background, normally in a few seconds:

- when `integration` moves: `bun --no-env-file frontend/scripts/accept.ts <revision>`
- when `main` moves: the [deploy script](deployment.md#backup-before-deploying)

Moving a bookmark with plain `jj` publishes nothing. If the job fails, you get a
desktop message, and the reason is in `~/.local/share/list_app/docs-publish.log`. To
try again, run `bun run publish:latest` in `docs-site/`.

The site can be ahead of the live app, because `integration` can hold work that is
not deployed.

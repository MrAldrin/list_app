# Svelte app and Bun server

SvelteKit serves the browser app and [JSON API](../docs/api.md) together.
See [architecture](../ARCHITECTURE.md).

## Setup

Use Node 26 via [fnm](https://github.com/Schniz/fnm) and **Bun 1.4.4** for
package installation and Vite builds. Install that Bun version with the
[official installer](https://bun.sh/docs/installation). `packageManager` in
`package.json` records the version; it does not install or enforce it.
Do not install project packages globally. Run every command from this folder.

```sh
fnm use        # picks Node 26 from .node-version
bun --version  # must print 1.4.4
bun install --frozen-lockfile
```

Commit `bun.lock` after an approved dependency change. Do not create an npm,
pnpm or Yarn lockfile. A clean install needs no existing `node_modules`.
Bun runs the root `prepare` script; dependency install scripts follow Bun's
[trust rules](https://bun.sh/docs/pm/lifecycle). Do not trust more packages
without checking why their script is needed.

The build script explicitly runs Vite on Bun. Vitest stays on Node; other tool
CLIs also use their Node shebangs. Do not run Vitest with `--bun` or use
`bun test`: run **`bun run test`**.

### Dependency advisories

Run `bun audit` after installation and before proposing a dependency change.
It checks the lockfile against the npm advisory service and returns a nonzero
status for known vulnerabilities. `bun install` does not run this check.
Review findings; do not run `bun audit fix` or change versions without approval.

## Develop

Start the [local server](../README.md#run-it-yourself) on port 8080.
For live browser edits, run `bun run dev` and open <http://localhost:5173/>.
Vite forwards API and install requests to port 8080. Rebuild and restart
Bun after server edits.

## Build

`bun run build` creates a static preview in `build/`. It has no server.

## Local TypeScript server

`bun run build:ts` builds the app and server in `build-ts/`. Start it from
the repository root as in the [quick start](../README.md#run-it-yourself).
Use only a test database. The server never creates it, but it applies
[migrations](../docs/deployment.md#schema-migrations) when it starts.
The pinned Bun adapter patch adds security and cache headers even for
assets that bypass SvelteKit hooks. A missing worker returns 404.

## Checks

```sh
bun run format && bun run lint && bun run test:lint && bun run check
bun run test:coverage && bun run test:ops && bun run build && bun run build:ts
```

- `format`: Prettier.
- `lint`: Prettier checks, then Oxlint, then the remaining ESLint checks.
- `test:lint`: checks the lint configuration and its Svelte coverage.
- `check`: TypeScript and Svelte type checks, including the service worker.
  The worker has its own configuration because it has no page or document.
- `test`: Vitest on Node, including server handlers and deployment tools.
- `test:coverage`: the same tests with V8 coverage. It enforces overall and
  server minimums for statements, branches, functions and lines. See
  `vite.config.ts` for scope and limits. The deploy checks use this command.
- `test:ops`: generated operation sequences against Bun.
- `test:list`: list Vitest cases without running them.

Native lint rules live in `.oxlintrc.json`. ESLint reads that file through
`eslint-plugin-oxlint` to turn off duplicate checks in JavaScript and TypeScript.
Keep the Oxlint and plugin versions matched. ESLint still checks `.svelte`
files in full: Oxlint reads their scripts, not their template expressions.
Svelte rules that apply to plain scripts also stay in ESLint. Do not replace
`bun run lint` with Oxlint alone. See the [coverage review](../docs/background/oxlint-first.md).

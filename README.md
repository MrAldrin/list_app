<img src="frontend/install/icons/icon-192.png" alt="" width="64" align="right">

# ListR — shared lists

A mobile-first web app for small groups to share shopping and other lists.

<p>
  <img src="docs/assets/screenshot-room.png" alt="A room with six lists and their due counts" width="250">
  <img src="docs/assets/screenshot-list.png" alt="A grocery list with store tags, quantities and due dates" width="250">
  <img src="docs/assets/screenshot-dark.png" alt="The same list in dark mode with the Catppuccin theme" width="250">
</p>

## TL;DR

- Share lists in password-protected rooms. Everyone sees changes live.
- Works offline. Edits wait on the phone and sync when the network is back.
- Installs on the home screen like an app.
- Built with Svelte, Bun, TypeScript and SQLite. Hosted on Railway.
- My first web app, built step by step with AI coding agents.

## Features

- **Rooms and lists:** a room holds a group's lists. A room password protects
  it. Admins send invitation links so people can make their own rooms.
- **Items:** quantities, notes, due dates, tags with colors, and suggestions
  from items you add often.
- **Live updates:** changes reach other open phones at once.
- **Offline use:** view and edit without a network.
- **Public list links:** share one list with someone outside the room.
  Anyone with the link can view and edit that list.
- **Light and dark mode** with six color themes.

## How it works

```mermaid
flowchart LR
    Phone[Phone browser<br/>Svelte app] -- JSON API --> Server[Bun server]
    Server -- live updates --> Phone
    Server --> DB[(SQLite)]
    Phone -.-> Store[On-device store<br/>for offline edits]
```

One Bun process serves both the API and the Svelte app. The
[architecture](ARCHITECTURE.md) explains the decisions.

## Run it yourself

Use Node 26 and [Bun](https://bun.sh) 1.4.4. From the repository root,
copy `.env.example` to `.env` if needed. Set a private `APP_PASSWORD`.
Run the database command once to create a local Home room:

```bash
(cd frontend && bun install --frozen-lockfile && bun run build:ts)
mkdir -p local_only
DB_PATH="$PWD/local_only/list.db" bun frontend/scripts/test-database.ts
DB_PATH="$PWD/local_only/list.db" LISTR_TS_PORT=8080 bun frontend/build-ts/index.js
```

Open <http://127.0.0.1:8080/admin> and sign in with that password.
See [development](docs/development.md) for tests, tools and local setup,
and [deployment](docs/deployment.md) for hosting.

## Quality

- Vitest for browser code, server code and development tools.
- Real-browser tests in Chromium, Firefox and WebKit, plus an Android emulator
  suite. See the [testing guide](docs/testing.md).
- Prettier, Oxlint and ESLint for formatting and linting, TypeScript for type checks.

## Repository map

| Path                               | Purpose                                                                    |
| ---------------------------------- | -------------------------------------------------------------------------- |
| `frontend/`                        | Svelte app and the Bun server (`src/lib/server/`).                         |
| `frontend/scripts/`                | Database setup, deploy, phone serving, test data and icons.                |
| `frontend/browser-tests/`          | Real-browser suite.                                                        |
| `frontend/android-tests/`          | Android emulator suite.                                                    |
| `docs/`                            | Current behavior, contracts and guides. Start at the [hub](docs/index.md). |
| `docs-site/`                       | Builds the [documentation site](docs/development.md#documentation-site).   |
| `plans/`                           | The [task entry point](plans/backlog.md) and detail for larger items.      |

[Architecture](ARCHITECTURE.md) · [Development guide](docs/development.md) ·
[All docs](docs/index.md)

# Real-browser tests

`frontend/browser-tests/` uses Playwright to run tests in Chromium, Firefox and WebKit
against a separate ListR server. Each test creates separate browser contexts
for room members and public visitors. They do not share cookies, storage or
sessions.

## Run

Run every command in this guide in `frontend/`:

```bash
node node_modules/@playwright/test/cli.js install chromium firefox webkit  # once
bun run test:tier browser
```

- Chromium alone uses six workers, and a run with several engines uses four. More
  workers make this machine swap. Runtime depends on the suite and machine; see
  [current measurements](background/test-suite-review.md).
- Playwright downloads its own browsers. On Linux, add `--with-deps` to the install
  command if system libraries are missing.
- WebKit is the engine used by every iPhone browser. Playwright's Linux WebKit
  is close to Safari but not identical. It is our Safari check. For device
  checks, see the [risk level](scope.md#risk-level).
- `bun run test` does not run these tests.

For one file or one test while debugging, give its path, with a line number if
needed:

```bash
bun run test:tier affected-browser browser-tests/items.spec.ts:54
```

## Phone look

Agents run this before they report UI work as done, then open every picture:

```bash
bun run test:tier phone-look
```

It walks the main phone flow (sign in, room, list, long list scrolled, search
while typing, room menu, create a room) in WebKit at iPhone size and saves the screenshots to
`.phone-look/` (ignored by jj). The test only proves that the flow runs. The
agent looks for blur, hidden or moved bars, overlaps and gaps. Add a screenshot
when you change a screen that the flow does not show. It does not replace a
check on a real iPhone.

## TypeScript server

The fixture starts the [Bun build](../frontend/README.md#local-typescript-server)
on a fresh database. Files named `server-*.spec.ts` exercise the built
server over HTTP without a browser. These include native SQLite, real cookies,
live streams, shutdown, install assets and startup checks.

## Engine selection

Tests run on Chromium only by default. Give a test the tag `@all-engines`
to run it on Firefox and WebKit too. Use it when the engine can
change the result, for example storage, offline behavior, native inputs, focus
or layout. Tag single tests, not whole files.

One broad journey for each engine-dependent feature keeps the tag. Other
cases of the same feature run on Chromium only. A test that failed on Firefox
or WebKit before also keeps it.

| Feature | Tests on all engines (file, without `.spec.ts`) |
| --- | --- |
| Service worker, Cache Storage | `service-worker` (cold offline deep link; waiting version), `old-service-worker` |
| Saved view, offline queue, IndexedDB | `offline` (saved views; edits survive a reload), `offline-conflicts` (refused tick; held edits after password reset), `offline-multidevice` (cleared site data) |
| Reconnect, real network loss | `offline-reconnect` (reconnect journey; revoked password; losing the network) |
| Cookies, sign-in, sign-out | `rooms` (start page and remembered room), `admin` (sign-in, create, reset) |
| Live stream | `live` (two phones), `restart` (open page recovers), `share` (visitor journey) |
| Native date, time zone | `item-date`, `due-center` (timed due; zone validation), `timed-due-offline` (all four, until lr-gt2.4 is fixed) |
| Keyboard, focus, native dialog | `items` (suggestion keyboard and touch; core list journey), `due-center` (bell journey; bell keyboard), `accessibility` (control names; focus returns), `dialog` |
| Layout, scroll, tap size | `bottom-bar`, `phone-fixes` (list top bar), `due-center-phone`, `tap-targets`, `toasts` |
| Stored theme, first paint | `theme` (saved theme paints first) |
| Unicode case rules | `items` (offline Unicode add) |
| Install manifest | `install-browser` (manifest follows the page) |
| Role split by engine | `deleted-lists` (stale write after list deletion) |
| Test harness | `browser-sessions` (WebKit profile storage) |

`bun run test:tier cross-engine --list` shows the exact list. The
[earlier matrix](background/engine-matrix-review-2026-11-08.md) records the
first engine review.

## Test tiers

These optional commands give feedback while you work. They do not replace the
required checks in `AGENTS.md`.

| Command (`bun run test:tier …`) | Selection |
| --- | --- |
| `frontend` | All Vitest tests |
| `smoke` | Four critical browser journeys on Chromium |
| `core` | Approved daily browser journeys, including smoke, on Chromium |
| `browser` | All browser tests on Chromium |
| `cross-engine` | The [all-engine tests](#engine-selection) on Firefox and WebKit |
| `phone-look` | The [phone look](#phone-look) |
| `affected-browser browser-tests/items.spec.ts` | The given files or tests, on Chromium |
| `android` | The [Android emulator suite](android-emulator-testing.md) |
| `full` | All Vitest and desktop-browser tests. It does not include Android |

Add `--list` to see the selection without a test run. A command stops at the first
failure and returns its exit code. An unknown path is an error. The runner does not
guess which files a change affects.

The runner takes two browser locks, in this order:
`/home/hsa/.local/state/night-loop/browser.lock` (machine-wide), then
`/home/hsa/.local/state/night-loop/list_app/browser.lock` (legacy).
Do not wrap the runner in either lock: taking the same lock twice hangs.
If you start Playwright directly, take both locks yourself with `flock`.
Run only one browser suite at a time.

The tags `@smoke` and `@core` select the two small tiers.
`frontend/scripts/test-tier.test.ts` holds the approved list of both, so a test
joins or leaves a tier only with a change there. Three reminder journeys in core
stay paused until S3; check the time again before they start to run.

For change-based selection, use `bun run test:select` and run
the commands it prints. That selector prints commands only.

Before a deploy, run the checks and smoke tier listed in the
[deployment checklist](deployment.md#deployment-checklist). Run the `full` tier
nightly and after broad or shared changes for feedback. The owner reviews the
result and follows up on failures. A full-tier failure does not block a deploy.

Do not add retries, skips, longer timeouts or arbitrary waits to hide failures.

## Isolation

- Each Playwright worker starts one server on a random loopback port. Before each
  test, the test setup empties its database and adds a new Home room. A test
  that stops or restarts the server, or needs an unused server, gets its own
  with the tag `@own-server`.
- The database, storage, logs, screenshots and traces live in
  `/tmp/listr-browser-tests/`. `.env` is ignored and test-only secrets are used. Real databases are
  never touched.
- WebKit uses a separate, disposable persistent profile for each session. Its
  private-mode CacheStorage does not survive page replacement
  ([Playwright #41618](https://github.com/microsoft/playwright/issues/41618)).
  Profiles are deleted after their contexts close. Replacement tabs stay blank
  until the old tab closes: closing WebKit's last tab would exit the browser.
- Unexpected API errors, server error logs and browser JavaScript errors fail the test.
- Servers and browsers are always shut down, even on failure.

## Debugging failures

Playwright prints the folder of a failed test, with its screenshots. The log of the
shared server is in `/tmp/listr-browser-tests/server-*/server.log`. A trace records
every step, but costs much processor time, so it is off by default. Record one for a
single test, then open it:

```bash
bun run test:tier affected-browser browser-tests/items.spec.ts:54 --trace
node node_modules/@playwright/test/cli.js show-trace /path/to/trace.zip
```

Traces hold test data only. Never point this harness at production.

## What it covers

- **Public sharing:** room login, Share link without a password, live updates
  between sessions, link reset, rejected edits from old tabs, bad tokens, tag
  edits by visitors, and rename rights.
- **Server restart:** remembered room access and share links survive a restart;
  an open room tab recovers and shows new items.
- **Stale actions:** an open tab that acts after a reset, password change or
  deletion cannot change data. The tests hold back server updates so the stale
  tab really sends its action, then check the database.
- **Checked-item visibility:** all modes, from private and public views, with
  live updates. Day boundaries are covered by unit tests.
- **Theme:** dark mode is in both room and list menus. The theme
  is remembered per browser, not per room, and is applied before the page
  scripts load (no flash). A color theme chosen in Appearance keeps its colors
  in dark mode and after a reload. Every theme's contrast is checked by
  `frontend/src/app-colors.test.ts`.
- **App:** on a phone-sized screen: start page,
  login and remembered room; list create, rename and delete; items, quantity,
  edit, delete and undo; tags, filter and hide-done; live updates between two
  phones; a list deleted while open; a password change that
  revokes open pages; light and dark mode; names for
  every control and keyboard focus. Toasts stay small and inside the screen,
  and list controls have 44 px tap areas (`tap-targets.spec.ts`).
  Suggestion rows are the exception: they are as tall as their text.

## Svelte build

The Svelte tests need `frontend/build-ts/`. If it is missing or older than the
frontend sources, the tests run `bun run build:ts` first. Without `bun` on the
`PATH` they fail and ask you to run `bun run build:ts` in `frontend/`.

Scenario-by-scenario detail and past timings are in
[background](background/browser-testing.md).

## Deleted-list regression checks

Another session deletes the list while a room page or public page is open. The
stale page then tries add, edit, toggle, quantity, tag or undo.

- Room page: shows "This list was deleted." and **Back to room**.
- Public page: shows a generic message with no room navigation.
- Room deletion removes room navigation from both.

Each action runs in both engines, with room and public pages split between
them.

## Limits

These are local HTTP tests in Chromium, Firefox and WebKit. They do not cover HTTPS
cookies, Railway, the production database, Safari, real phone installs, or OS
share sheets. For Android, see the
[emulator suite](android-emulator-testing.md).

# Browser tests

`frontend/browser-tests/` runs the built app in real browsers with Playwright.
Every test uses its own test data. Room members and visitors have separate
browser sessions.

## Run

Run every command in this guide in `frontend/`:

```bash
node node_modules/@playwright/test/cli.js install chromium firefox webkit  # once
bun run test:tier browser
```

On Linux, add `--with-deps` to the install command if system libraries are
missing. To run one file or one test:

```bash
bun run test:tier affected-browser browser-tests/items.spec.ts:54
```

The tests need `frontend/build-ts/`. They build it when it is missing or old.

## Test tiers

| Command (`bun run test:tier …`) | Runs |
| --- | --- |
| `frontend` | All Vitest tests |
| `smoke` | Four critical browser journeys on Chromium |
| `core` | The daily browser journeys on Chromium, including smoke |
| `browser` | All browser tests on Chromium |
| `cross-engine` | The [all-engine tests](#engine-selection) on Firefox and WebKit |
| `phone-look` | The [phone look](#phone-look) |
| `affected-browser <file>` | The given files or tests on Chromium |
| `android` | The [Android emulator suite](android-emulator-testing.md) |
| `full` | All Vitest and browser tests, but not Android |

- Add `--list` to see the tests without running them.
- `frontend/scripts/test-tier.test.ts` holds the approved lists for `smoke` and
  `core`. Change it to add or remove a test.
- Run `full` after broad changes. No schedule starts it. A failure there does not block a
  deploy. The [deployment checklist](deployment.md#deployment-checklist) does.

### One suite at a time

The runner takes two locks, in this order:

1. `/home/hsa/.local/state/night-loop/browser.lock`
2. `/home/hsa/.local/state/night-loop/list_app/browser.lock`

Do not wrap the runner in either lock: it would wait forever. If you start
Playwright directly, take both locks yourself with `flock`.

Chromium alone uses six workers. Several engines together use four. More make this
machine swap memory to disk, which is slower.

## Phone look

Run this before you report interface work as done, then open every picture:

```bash
bun run test:tier phone-look
```

It walks through the main screens in WebKit at iPhone size and saves pictures in
`.phone-look/`. The test proves only that the steps work. Look for blur, hidden or
moved bars, overlaps and gaps. Add a picture when you change a screen that is not
there. It does not replace a real iPhone.

## Engine selection

Tests run on Chromium only, unless they have the tag `@all-engines`. Use the tag
when the engine can change the result: storage, offline use, native inputs, focus
or layout. Tag one broad test per feature, not whole files. Keep the tag on a test
that has failed on Firefox or WebKit before.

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
| Pictures (canvas, file input) | `pictures` (photo to every phone; four pictures and undo; links) |
| Unicode case rules | `items` (offline Unicode add) |
| Install manifest | `install-browser` (manifest follows the page) |
| Role split by engine | `deleted-lists` (stale write after list deletion) |
| Test harness | `browser-sessions` (WebKit profile storage) |

`bun run test:tier cross-engine --list` shows the exact list.

## Isolation

- Each worker starts one server on a random local port and empties its database
  before each test. A test that stops the server, or needs an unused one, has the
  tag `@own-server`.
- Everything is stored in `/tmp/listr-browser-tests/`. The tests ignore `.env` and
  never touch real databases.
- Unexpected API errors, server errors and page errors fail the test.
- `server-*.spec.ts` tests the built server over HTTP, without a browser.
- WebKit gets a new profile on disk for each session, because its private mode
  loses the cache ([Playwright #41618](https://github.com/microsoft/playwright/issues/41618)).
  The old tab closes last, because WebKit exits with its last tab.

## Debugging failures

Playwright prints the folder of a failed test, with its pictures. The server log
is in `/tmp/listr-browser-tests/server-*/server.log`. A trace records every step.
It is slow, so record one for a single test and open it:

```bash
bun run test:tier affected-browser browser-tests/items.spec.ts:54 --trace
node node_modules/@playwright/test/cli.js show-trace /path/to/trace.zip
```

## Limits

These tests use local HTTP. They do not cover HTTPS cookies, Railway, Safari on a
real iPhone, or the phone's share menu. Scenario details and past timings are in
[background](background/browser-testing.md).

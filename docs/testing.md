# Testing

Tests check what the app does, not how many tests there are. The
[risk level](scope.md#risk-level) says how much testing a release needs.

## Test layers

| Layer | Checks | Does not prove |
| --- | --- | --- |
| Server (Vitest) | Requests, access and writes on a temporary SQLite database | Bun's own SQLite. The built-server tests cover that. |
| Frontend (Vitest) | Page state, offline storage, the queue and some components | Real browser behavior |
| Tools (Vitest) | Deploy, phone serving, test data and test selection | Real remote commands |
| [Browser](browser-testing.md) | Full journeys in Chromium. Some also run in Firefox and WebKit | HTTPS or a real phone |
| [Android](android-emulator-testing.md) | Chrome and the installed app on an emulator | iPhone behavior |

## What to run

Run these in `frontend/`:

| When | Command |
| --- | --- |
| While you edit | The affected tests |
| Before you finish a change | The [required checks](../frontend/README.md#checks) and `bun run test:tier core` |
| Before a deploy | The [deployment checklist](deployment.md#deployment-checklist) |

`core` includes the smoke tests. Also run the browser tests of any other feature
that you changed.

### Let a tool choose

`bun run test:select` compares your change with `integration` and prints the test
commands for it, with reasons. It does not run them. Use `--base <revision>` for
another starting point. If it does not know a file, it selects everything. "No
changes" is not a test pass. Its choice does not replace the required checks.

## Rules

- Use only temporary databases and test passwords.
- Do not hide failures with retries, skips or waits.
- Keep the first failure and its logs. If a rerun passes, call the test flaky.
- Run one browser suite at a time.
- For a speed claim, compare several equal runs. Do not count setup or build
  time. Do not add up the times of parallel tests.

## Known limits

- Browser tests for personal reminder settings are paused until that feature is
  ready ([record](background/reminders-p2-validation.md#deliberately-paused-browser-checks)).
- WebKit on Linux is close to Safari, but it is not an iPhone.
- Coverage numbers do not show that a test checks the right thing.

Measurements: [test suite review](background/test-suite-review.md).

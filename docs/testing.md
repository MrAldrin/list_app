# Testing ListR

Use tests to check observable app behavior, not only fixture setup or test counts.
The [scope](scope.md#risk-level) owns release risk and acceptance rules.

## Test layers

| Layer | What it checks | Main limit |
| --- | --- | --- |
| Python (`tests/`) | Development tools, including seeding and phone serving | Does not run the app UI. |
| Server (Vitest) | Real request handlers and hooks, including access and write transactions, on disposable SQLite databases | Node supplies SQLite through a test adapter. Built Bun tests check native behavior. |
| Frontend (`frontend/src/**/*.test.ts`) | Client state, offline storage and queue rules, synchronization, and selected component behavior | Simulated browser APIs do not prove real engine behavior. |
| Browser (`browser_tests/`) | Real UI journeys, separate member/visitor sessions, live updates, offline behavior, and stale access. Chromium runs every test; Firefox and WebKit run one journey for each [engine-dependent feature](browser-testing.md#engine-selection) | Local HTTP is not production HTTPS or a real phone installation. Firefox and WebKit run outside the deploy gate, so their findings can arrive after a deploy. |
| Android (`android_tests/`) | Chrome and installed-app journeys on the dedicated emulator | It does not establish iPhone behavior. Run serially. |

## Commands and isolation

- Python commands and worker defaults: [development guide checks](development.md#tests-and-code-checks).
  Required Python format, lint, test, and type checks: [agent rules](../AGENTS.md#python-quality-checks).
- Frontend setup and checks: [frontend guide](../frontend/README.md#checks).
- Browser setup, explicit worker counts, disposable servers, and traces:
  [browser guide](browser-testing.md).
- Device setup, serial execution, and cleanup:
  [Android guide](android-emulator-testing.md).

Run affected tests while editing. Run the required completion checks before
reporting a change as verified. For daily feedback, run
`uv run python scripts/run_test_tier.py fast`, then
`uv run python scripts/run_test_tier.py core`. Core includes smoke; do not run
smoke again for the same feedback check. Also run affected non-core browser
journeys when changing those features. This does not change the
[deployment checks](deployment.md#deployment-checklist).

Vitest runs the Effect driver with Node's SQLite binding. Each handler test
has a fresh database and runtime. Bun hashes passwords. The room access tests
check the production bcrypt cost. Admin and reminder fixtures check the requested
cost, then use a cheaper hash. The built-server tests check HTTP cookies and
headers. Deployment tests use local files and simulated remote commands.

The service worker tests exercise cache decisions with a test manifest and
simulated storage. The browser tests check installation and real offline loads.
Do not replace a required engine or device check with a faster layer. Use only
disposable databases and test credentials.

## Optional change-based feedback

From the repository root, run `uv run python scripts/select_tests.py`.
Use `--base <revision>` to override `integration`. The script reports resolved
base and candidate commit IDs, reasons, and shell commands. It prints only;
it never runs tests. `--candidate` must resolve to the current workspace revision.
An empty diff means no changes, not a test pass.

The explicit starting sets follow the
selection map at `docs/background/test-selection-map-2026-11-09.md` on bookmark
`lr-005.1.2` (read it with `jj file show -r lr-005.1.2 <path>`). This tool covers isolated scripts, theme UI and reminder logic.
Other source areas conservatively select full feedback. Shared code, unknown
paths, additions, deletions, renames, missing mapped tests, and invalid diffs
also select full feedback. Background prose needs no product tests; maintained
preview Markdown selects the docs build test. Mixed changes use the widest rule.
Browser commands retain all engines and the machine-wide night-loop lock.
Check Android relevance separately. These commands do not replace required
completion or deploy checks and are not proof of complete impact coverage.

Run selector unit tests separately with
`uv run python scripts/selector_selftest.py`. They use synthetic files and do
not change the existing product pytest collection.

## Reliability and measurement

Keep the first failure and its logs and traces. A pass on rerun is a flaky
outcome, not a clean first-run pass. Report failed tests, teardown errors,
intentional skips, and environment blockers separately. Do not add retries,
waits, or skips to hide failures.

Measure one suite at a time. Record the revision, command, engine, worker count,
and total elapsed time. Separate dependency setup and builds from test time.
Parallel per-test durations are worker time, not total elapsed time. Use repeated
comparable runs before claiming a speed improvement. Read the
[test runtime report](reports/test-suite-runtime-2026-11-05.md) for the overnight
measurement summary and its limits. The detailed
[measurement record](background/test-suite-review.md) stays in the repository.

## Known limits

- Personal-reminder settings browser checks remain deliberately paused until S3.
  Due-date and public-share checks remain active. See
  [P2 validation](background/reminders-p2-validation.md#deliberately-paused-browser-checks).
- Linux WebKit is the Safari check, not proof of real iPhone installation or OS
  behavior. Device acceptance rules remain in the [scope](scope.md#risk-level).
- Android coverage and benchmark changes need the decisions in the
  [speed plan](../plans/test-suite-speed.md#resume-here--remaining-work).
- Coverage percentages and passing counts do not establish assertion quality.
  The risk-led review is bounded; unreviewed areas are not declared complete.

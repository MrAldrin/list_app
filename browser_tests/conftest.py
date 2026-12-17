"""Opt-in real-browser tests; never use the developer's database or credentials."""

import fcntl
import os
import shutil
import sqlite3
import subprocess
import sys
import time
import uuid
from contextlib import closing
from http.client import HTTPException
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.request import urlopen

import pytest
from playwright.sync_api import Page, sync_playwright
from server_launcher import AppServer

ROOT = Path(__file__).resolve().parents[1]
FRONTEND = ROOT / "frontend"
TS_ENTRY = FRONTEND / "build-ts" / "index.js"
PASSWORD = "browser-test-room-password"


class TestServer(AppServer):
    """The app server for browser tests, with the browser test password."""

    __test__ = False
    password = PASSWORD

    def reset_data(self) -> None:
        """Empty the database and add a new Home room, as after a first start.

        The new room has a new ID and slug, so nothing the server remembers
        about an earlier test's room (live streams, failed sign-ins) fits it.
        """
        with closing(sqlite3.connect(self.database, timeout=10)) as db:
            db.execute("PRAGMA foreign_keys = OFF")
            if self._home_hash is None:
                [(self._home_hash,)] = db.execute(
                    "SELECT password_hash FROM rooms WHERE name = 'Home'"
                )
            tables = [
                name
                for (name,) in db.execute(
                    "SELECT name FROM sqlite_master WHERE type = 'table'"
                )
                if name not in KEPT_TABLES
            ]
            # Twice: deleting lists and items writes rows to `deletions`.
            for _ in range(2):
                for table in tables:
                    db.execute(f'DELETE FROM "{table}"')
            db.execute(
                "INSERT INTO rooms (name, slug, password_hash) VALUES (?, ?, ?)",
                ("Home", f"home-{uuid.uuid4().hex[:6]}", self._home_hash),
            )
            db.commit()

    _home_hash: str | None = None


class TypeScriptTestServer(TestServer):
    """Run the Bun build on the same disposable SQLite schema as Python tests."""

    def __init__(self, directory: Path, entry: Path = TS_ENTRY) -> None:
        bun = shutil.which("bun")
        if bun is None or not entry.is_file():
            pytest.fail(
                "Bun server missing. Install Bun and run `bun run build:ts` in frontend/."
            )
        self.entry = entry
        super().__init__(
            directory, command=lambda _port: [bun, "--no-env-file", str(self.entry)]
        )
        self.env.update(
            LISTR_TS_HOST="127.0.0.1",
            LISTR_TS_PORT=str(self.port),
            LISTR_TS_ORIGIN=self.url,
            LISTR_TS_SHUTDOWN_TIMEOUT="1",
            LISTR_TS_SOCKET_PATH="",
            DB_BACKUP_PATH=str(directory / "app-test-pre-migration.db"),
        )

    def start(self) -> None:
        # Use the existing schema setup only. No Python server or API proxy.
        if not self.database.exists():
            subprocess.run(
                [
                    sys.executable,
                    "-c",
                    "from database_setup import open_database; open_database()",
                ],
                cwd=self.directory,
                env=self.env,
                check=True,
            )
        super().start()

    def _answers(self) -> bool:
        try:
            with urlopen(f"{self.url}/healthz", timeout=1) as response:
                return response.status == 200
        except (OSError, HTTPException):
            return False


def make_test_server(config: pytest.Config, directory: Path) -> TestServer:
    if config.getoption("--browser-backend") == "typescript":
        return TypeScriptTestServer(directory)
    return TestServer(directory)


# Not test data: SQLite's ID counters and the item-name key version.
KEPT_TABLES = frozenset({"sqlite_sequence", "item_name_key_metadata"})


def _assert_no_traceback(log: str) -> None:
    assert "Traceback (most recent call last)" not in log, log


@pytest.fixture(scope="session")
def shared_server(pytestconfig, tmp_path_factory):
    """One app server for all tests of this pytest-xdist worker."""
    server = make_test_server(pytestconfig, tmp_path_factory.mktemp("shared-server"))
    try:
        server.start()
        yield server
    finally:
        server.stop()


@pytest.fixture
def server(request, tmp_path):
    """The app server with an empty database and a new Home room.

    Tests share one server process per worker; starting one takes about a
    second. A test that stops or restarts the server, or needs a server that
    no earlier test has used, asks for its own with `@pytest.mark.own_server`.
    """
    if request.node.get_closest_marker("own_server") is not None:
        server = make_test_server(request.config, tmp_path)
        try:
            server.start()
            yield server
        finally:
            server.stop()
            _assert_no_traceback(
                server.log_path.read_text() if server.log_path.exists() else ""
            )
        return
    server = request.getfixturevalue("shared_server")
    server.reset_data()
    log_start = server.log_path.stat().st_size
    yield server
    running = server.process is not None and server.process.poll() is None
    with server.log_path.open() as log:
        log.seek(log_start)
        new_log = log.read()
    if not running:
        # Keep the worker's later tests usable, then fail this one.
        server.start()
    assert running, "The test stopped the shared server; mark it own_server."
    _assert_no_traceback(new_log)


def pytest_configure(config: pytest.Config) -> None:
    config.addinivalue_line(
        "markers", "own_server: start a separate app server for this test"
    )
    config.addinivalue_line(
        "markers",
        "all_engines: also run on Firefox and WebKit; the engine can change the result",
    )
    config.addinivalue_line(
        "markers", "phone_look: WebKit only; saves phone screenshots to .phone-look/"
    )


def pytest_generate_tests(metafunc: pytest.Metafunc) -> None:
    if "browser" not in metafunc.fixturenames:
        return
    # Chromium is the default. See docs/browser-testing.md for when to add
    # all_engines.
    engines = ["chromium"]
    if metafunc.definition.get_closest_marker("all_engines") is not None:
        engines = ["chromium", "firefox", "webkit"]
    if metafunc.definition.get_closest_marker("phone_look") is not None:
        engines = ["webkit"]  # the engine of every iPhone browser
    metafunc.parametrize("browser", engines, indirect=True, scope="session")


@pytest.fixture(scope="session")
def browser(request):
    with sync_playwright() as playwright:
        browser = getattr(playwright, request.param).launch()
        print(f"Browser: {request.param} {browser.version}")
        yield browser
        browser.close()


API_PREFIX = "/api/v1/"
API_QUIET_SECONDS = 0.3


def track_api_requests(page: Page, lost: list[str] | None = None) -> None:
    """Remember which API requests of the page have not answered yet.

    `lost` collects each request that failed or that a page load cancelled. A
    teardown error shows the list, so a cancelled request has a name.

    A live stream counts as answered when its response starts.

    A request of a document that the page has left never answers: a page load
    cancels it, often without a failure event. It is dropped when the new
    document arrives. Keeping it made each close wait the full
    `wait_for_api_idle` time.
    """
    pending: set = set()
    page.api_pending = pending
    page.api_last_activity = time.monotonic()

    def touch():
        page.api_last_activity = time.monotonic()

    leaving = False

    def started(request):
        nonlocal leaving
        if request.is_navigation_request() and request.frame == page.main_frame:
            leaving = True
        elif API_PREFIX in request.url:
            pending.add(request)
            touch()

    def navigated(frame):
        # A new document: every request of the old one is cancelled now.
        nonlocal leaving
        if leaving and frame == page.main_frame:
            leaving = False
            if lost is not None:
                lost.extend(
                    f"{r.method} {r.url} (open when the page loaded {frame.url})"
                    for r in pending
                )
            pending.clear()
            touch()

    def ended(request):
        if request in pending:
            pending.discard(request)
            touch()

    page.on("request", started)
    page.on("framenavigated", navigated)
    page.on("response", lambda response: ended(response.request))
    page.on("requestfinished", ended)

    def failed(request):
        if lost is not None and API_PREFIX in request.url:
            lost.append(f"{request.method} {request.url} ({request.failure})")
        ended(request)

    page.on("requestfailed", failed)


def wait_for_api_idle(page: Page, timeout_ms: int = 5_000) -> None:
    """Wait until the page has sent no API request for a short while.

    The room reloads and reopens its live stream after route changes. WebKit
    reports requests that a navigation or a closing page cancels as page
    errors, so tests wait before they leave a page.
    """
    if not hasattr(page, "api_pending"):
        return
    waited = 0
    while waited < timeout_ms and not page.is_closed():
        quiet = time.monotonic() - page.api_last_activity >= API_QUIET_SECONDS
        # A live stream that the test holds on purpose never answers.
        held = getattr(page, "live_stream_held", False)
        waiting = [
            r for r in page.api_pending if not (held and r.url.endswith("/events"))
        ]
        if quiet and not waiting:
            return
        page.wait_for_timeout(25)
        waited += 25


# WebKit reports a request that a reload cancels as a page error, e.g.
# "/api/v1/rooms/<slug>/session due to access control checks."
RELOAD_CANCEL_ERROR = "due to access control checks"
# The live-update stream (/events) is long-lived; WebKit reports it the same way
# when the network goes away or a page closes. The app reconnects by design.
EVENTS_STREAM_CANCEL_ERROR = "/events due to access control checks"


class BrowserSessions:
    """Separate browser contexts with traces, screenshots and error checks."""

    def __init__(self, browser, directory: Path):
        self.browser = browser
        self.directory = directory
        self.contexts = []
        self.profiles = []
        self.errors = []
        self.lost_requests: list[str] = []

    def new_page(self, role: str, **options) -> Page:
        """Open a page in a new context: its own cookies, storage and session."""
        if self.browser.browser_type.name == "webkit":
            # WebKit's ephemeral CacheStorage does not survive page replacement
            # (Playwright #41618). Exercise normal-browser storage, not private mode.
            profile = TemporaryDirectory(prefix="webkit-profile-", dir=self.directory)
            self.profiles.append(profile)
            storage_state = options.pop("storage_state", None)
            context = self.browser.browser_type.launch_persistent_context(
                profile.name, **options
            )
        else:
            storage_state = None
            context = self.browser.new_context(**options)
        self.contexts.append((role, context))
        if storage_state is not None:
            context.set_storage_state(storage_state)
        # Exercise the copy-dialog fallback, not OS-native sharing dialogs.
        context.add_init_script(
            "Object.defineProperty(navigator, 'share', {value: undefined})"
        )
        context.on("weberror", self.record_error)
        context.tracing.start(screenshots=True, snapshots=True, sources=True)
        # Persistent contexts already have one blank tab; do not leave a keeper.
        page = context.pages[0] if context.pages else context.new_page()
        track_api_requests(page, self.lost_requests)
        return page

    def record_error(self, error) -> None:
        """Keep a page error, except a reload cancel that the page expects."""
        message = str(error.error)
        page = error.page
        if EVENTS_STREAM_CANCEL_ERROR in message:
            return
        if (
            page is not None
            and getattr(page, "expects_reload_cancel", False)
            and RELOAD_CANCEL_ERROR in message
        ):
            return
        self.errors.append(message)

    def close(self):
        cleanup_errors = []
        for role, context in self.contexts:
            try:
                for index, page in enumerate(context.pages):
                    if not page.is_closed():
                        try:
                            wait_for_api_idle(page)
                            page.screenshot(
                                path=str(self.directory / f"{role}-{index}.png")
                            )
                        except Exception as exc:  # noqa: BLE001 - keep cleaning up
                            cleanup_errors.append(exc)
                try:
                    context.tracing.stop(path=str(self.directory / f"{role}-trace.zip"))
                except Exception as exc:  # noqa: BLE001 - keep cleaning up
                    cleanup_errors.append(exc)
            finally:
                try:
                    context.close()
                except Exception as exc:  # noqa: BLE001 - report cleanup errors
                    cleanup_errors.append(exc)
        for profile in self.profiles:
            try:
                profile.cleanup()
            except Exception as exc:  # noqa: BLE001 - keep cleaning up
                cleanup_errors.append(exc)
        if self.errors:
            cleanup_errors.append(
                AssertionError(
                    "Unhandled browser errors:\n"
                    + "\n".join(self.errors)
                    + "\nAPI requests that failed or that a page load cancelled:\n"
                    + "\n".join(self.lost_requests[-20:])
                )
            )
        if cleanup_errors:
            raise ExceptionGroup(
                "Browser diagnostics and cleanup failed", cleanup_errors
            )


# Svelte frontend ------------------------------------------------------------

BUILD_INDEX = FRONTEND / "build" / "index.html"
BUILD_INPUTS = (
    "src",
    "static",
    "package.json",
    "bun.lock",
    "vite.config.ts",
    "tsconfig.json",
)


def _newest_build_input() -> float:
    newest = 0.0
    for name in BUILD_INPUTS:
        path = FRONTEND / name
        files = path.rglob("*") if path.is_dir() else [path]
        for file in files:
            if file.is_file():
                newest = max(newest, file.stat().st_mtime)
    return newest


def _svelte_build_is_current() -> bool:
    return (
        BUILD_INDEX.is_file() and BUILD_INDEX.stat().st_mtime >= _newest_build_input()
    )


@pytest.fixture(scope="session")
def svelte_build(tmp_path_factory):
    """Make sure frontend/build matches frontend/src; build it if needed.

    The test servers serve the app only if the build exists when they start.
    """
    # pytest-xdist workers share the parent of their base temp folder.
    shared = tmp_path_factory.getbasetemp()
    if os.environ.get("PYTEST_XDIST_WORKER"):
        shared = shared.parent
    with (shared / "svelte-build.lock").open("w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if _svelte_build_is_current():
            return
        bun = shutil.which("bun")
        if bun is None:
            pytest.fail(
                "The Svelte build is missing or older than frontend/src, and Bun "
                "is not on PATH. Run `bun run build` in frontend/ first."
            )
        print("Building the Svelte frontend (bun run build)")
        result = subprocess.run(
            [bun, "run", "build"],
            cwd=FRONTEND,
            capture_output=True,
            text=True,
            check=False,
        )
        if result.returncode != 0 or not BUILD_INDEX.is_file():
            pytest.fail(
                "`bun run build` failed in frontend/:\n" + result.stdout + result.stderr
            )


@pytest.fixture
def svelte_assets(request) -> Path:
    """The client files served by the selected build."""
    if request.config.getoption("--browser-backend") == "typescript":
        return TS_ENTRY.parent / "client"
    request.getfixturevalue("svelte_build")
    return BUILD_INDEX.parent


@pytest.fixture
def svelte_server(request, svelte_assets):
    """The selected test server with the Svelte app at /."""
    return request.getfixturevalue("server")


@pytest.fixture
def open_session(browser, tmp_path):
    """Open pages in new browser contexts: `open_session(role, **options)`."""
    browser_sessions = BrowserSessions(browser, tmp_path)
    try:
        yield browser_sessions.new_page
    finally:
        browser_sessions.close()

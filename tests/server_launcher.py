"""Start the app in a subprocess for tests. Does not import Playwright.

The test database and password are never the developer's own.
"""

import os
import socket
import sqlite3
import subprocess
import time
import uuid
from collections.abc import Sequence
from contextlib import closing
from http.client import HTTPException
from pathlib import Path
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[1]
FRONTEND = ROOT / "frontend"
TS_ENTRY = FRONTEND / "build-ts" / "index.js"
KEPT_TABLES = frozenset({"sqlite_sequence", "item_name_key_metadata"})
START_TIMEOUT = 30.0
STOP_TIMEOUT = 10.0


def free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


class TestServer:
    """One app server in a subprocess, with its database and log in `directory`."""

    __test__ = False
    password = "browser-test-room-password"
    _home_hash: str | None = None

    def __init__(self, directory: Path, entry: Path = TS_ENTRY) -> None:
        if not entry.is_file():
            raise RuntimeError("Install Bun and run bun run build:ts in frontend/")
        self.directory = directory
        self.entry = entry
        self.database = directory / "app-test.db"
        self.log_path = directory / "server.log"
        self.process: subprocess.Popen | None = None
        self.log_file = None
        self.port = free_port()
        self.url = f"http://127.0.0.1:{self.port}"
        self.env = {
            **os.environ,
            "DB_PATH": str(self.database),
            "APP_PASSWORD": self.password,
            "LISTR_TS_HOST": "127.0.0.1",
            "LISTR_TS_PORT": str(self.port),
            "LISTR_TS_ORIGIN": self.url,
            "LISTR_TS_SHUTDOWN_TIMEOUT": "1",
            "LISTR_TS_SOCKET_PATH": "",
        }

    def start(self) -> None:
        """Start the server and wait until `/healthz` answers.

        On early exit or timeout, stop the process and raise with the log.
        """
        if not self.database.exists():
            subprocess.run(
                [
                    "bun",
                    "--no-env-file",
                    str(FRONTEND / "scripts/test-database.ts"),
                    "--browser",
                ],
                cwd=self.directory,
                env=self.env,
                check=True,
            )
        self.log_file = self.log_path.open("a")
        self.process = subprocess.Popen(
            ["bun", "--no-env-file", str(self.entry)],
            cwd=self.directory,
            env=self.env,
            stdout=self.log_file,
            stderr=subprocess.STDOUT,
        )
        if self._wait_until_ready():
            return
        self.stop()
        raise RuntimeError(f"Test app failed to start:\n{self._log()}")

    def _wait_until_ready(self) -> bool:
        deadline = time.monotonic() + START_TIMEOUT
        while time.monotonic() < deadline:
            if self.process is None or self.process.poll() is not None:
                return False
            if self._answers():
                return True
            time.sleep(0.1)
        return False

    def _answers(self) -> bool:
        try:
            with urlopen(f"{self.url}/healthz", timeout=1) as response:
                return response.status == 200
        except (OSError, HTTPException):
            return False

    def stop(self, *, graceful: bool = True) -> None:
        """Stop the test server. Use graceful=False to simulate an abrupt outage."""
        if self.process and self.process.poll() is None:
            if graceful:
                self.process.terminate()
            else:
                self.process.kill()
            try:
                self.process.wait(timeout=STOP_TIMEOUT)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait(timeout=5)
        if self.log_file:
            self.log_file.close()
            self.log_file = None

    def restart(self) -> None:
        self.stop()
        self.start()

    def query(self, sql: str, parameters: Sequence = ()) -> list[tuple]:
        # Read-only connection: assertions cannot accidentally modify app state.
        with closing(
            sqlite3.connect(f"file:{self.database}?mode=ro", uri=True)
        ) as connection:
            return connection.execute(sql, parameters).fetchall()

    @property
    def room_slug(self) -> str:
        return self.query("SELECT slug FROM rooms WHERE name = 'Home'")[0][0]

    @property
    def room_url(self) -> str:
        return f"{self.url}/room/{self.room_slug}"

    def _log(self) -> str:
        return self.log_path.read_text() if self.log_path.exists() else ""

    def reset_data(self) -> None:
        """Empty the database and add a new Home room, as after a first start.

        The new room has a new slug, so nothing the server remembers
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

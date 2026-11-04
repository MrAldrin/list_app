"""External restore-state persistence only; no scheduler or notification sends."""

import json
import os
import sqlite3
import stat
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from dataclasses import FrozenInstanceError
from datetime import UTC, datetime, timedelta, timezone
from pathlib import Path
from threading import Event

import pytest

from reminders import restore_state
from reminders.restore_state import (
    RestoreState,
    RestoreStateError,
    initialize_paused,
    pause,
    read_restore_state,
    resume,
)

CUTOFF = datetime(2026, 11, 4, 12, 34, 56, 123456, tzinfo=UTC)
SRC = Path(__file__).resolve().parents[1] / "src"


@pytest.fixture
def path(tmp_path):
    return tmp_path / "external-state.json"


def private_write(path, raw):
    path.write_bytes(raw)
    path.chmod(0o600)


def document(**changes):
    fields = {"version": 1, "paused": True, "resume_cutoff": None}
    fields.update(changes)
    return json.dumps(fields).encode()


def test_initialize_is_explicit_paused_private_and_immutable(path):
    with pytest.raises(RestoreStateError):
        read_restore_state(path)
    assert not path.exists()
    state = initialize_paused(path)
    assert state == RestoreState(paused=True)
    assert state.version == 1
    assert read_restore_state(path) == state
    assert stat.S_IMODE(path.stat().st_mode) == 0o600
    assert stat.S_IMODE(path.with_suffix(".json.lock").stat().st_mode) == 0o600
    with pytest.raises(FrozenInstanceError):
        state.paused = False
    with pytest.raises(FrozenInstanceError):
        state.version = 2
    assert json.loads(path.read_bytes()) == {
        "version": 1,
        "paused": True,
        "resume_cutoff": None,
    }


def test_pause_retains_cutoff_and_resume_is_monotonic(path):
    initialize_paused(path)
    assert pause(path) == RestoreState(paused=True)
    assert resume(path, CUTOFF) == RestoreState(paused=False, resume_cutoff=CUTOFF)
    assert pause(path) == RestoreState(paused=True, resume_cutoff=CUTOFF)
    before = path.read_bytes()
    with pytest.raises(RestoreStateError, match="backward"):
        resume(path, CUTOFF - timedelta(microseconds=1))
    assert path.read_bytes() == before
    assert resume(path, CUTOFF).resume_cutoff == CUTOFF
    later = CUTOFF + timedelta(microseconds=1)
    assert resume(path, later).resume_cutoff == later
    assert read_restore_state(path) == RestoreState(paused=False, resume_cutoff=later)
    assert stat.S_IMODE(path.stat().st_mode) == 0o600
    assert b"2026-11-04T12:34:56.123457Z" in path.read_bytes()


@pytest.mark.parametrize(
    "cutoff",
    [
        datetime(2026, 1, 1),
        CUTOFF.astimezone(timezone(timedelta(hours=1))),
        None,
        "2026-11-04",
    ],
)
def test_resume_rejects_non_utc_or_non_datetime_without_change(path, cutoff):
    initialize_paused(path)
    before = path.read_bytes()
    with pytest.raises(RestoreStateError):
        resume(path, cutoff)
    assert path.read_bytes() == before


def test_snapshot_requires_boolean_and_cutoff_when_unpaused():
    with pytest.raises(RestoreStateError):
        RestoreState(paused=1)
    with pytest.raises(RestoreStateError):
        RestoreState(paused=False)
    with pytest.raises(RestoreStateError):
        RestoreState(paused=True, resume_cutoff=datetime(2026, 1, 1))
    zero_offset = timezone(timedelta(0), "zero")
    assert (
        RestoreState(
            paused=False, resume_cutoff=CUTOFF.replace(tzinfo=zero_offset)
        ).resume_cutoff.tzinfo
        is UTC
    )


@pytest.mark.parametrize(
    "raw",
    [
        b"",
        b"{",
        b"\xff",
        b"null",
        b"[]",
        b"true",
        b"{}",
        b'{"version":1,"paused":true}',
        b'{"version":1,"resume_cutoff":null}',
        b'{"paused":true,"resume_cutoff":null}',
        b"{} trailing",
        b"{" + b" " * 1024 + b"}",
        b"[" * 510 + b"]" * 510,
        b'{"version":1,"paused":true,"paused":false,"resume_cutoff":null}',
        b'{"version":1,"version":1,"paused":true,"resume_cutoff":null}',
        b'{"version":1,"paused":true,"resume_cutoff":null,"resume_cutoff":null}',
        document(version=True),
        document(version=1.0),
        document(version=2),
        document(version=None),
        document(paused=0),
        document(paused="true"),
        document(paused=None),
        document(paused=[]),
        document(resume_cutoff=3),
        document(resume_cutoff={}),
        document(extra="field"),
        document(paused=False),
        document(resume_cutoff="2026-11-04T12:34:56Z"),
        document(resume_cutoff="2026-11-04T12:34:56.123456+00:00"),
        document(resume_cutoff="2026-11-04T12:34:56.123456+01:00"),
        document(resume_cutoff="2026-11-04T12:34:56.123456"),
        document(resume_cutoff="2026-02-30T12:34:56.123456Z"),
        document(resume_cutoff="2026-11-04T12:34:60.123456Z"),
        document(resume_cutoff="0000-01-01T00:00:00.000000Z"),
        b'{"version":1,"paused":NaN,"resume_cutoff":null}',
        b'{"version":Infinity,"paused":true,"resume_cutoff":null}',
    ],
)
def test_malformed_state_is_typed_fail_closed_and_never_repaired(path, raw):
    private_write(path, raw)
    for operation in (
        read_restore_state,
        pause,
        lambda p: resume(p, CUTOFF),
        initialize_paused,
    ):
        with pytest.raises(RestoreStateError):
            operation(path)
        assert path.read_bytes() == raw


@pytest.mark.parametrize(
    "operation", [read_restore_state, pause, lambda p: resume(p, CUTOFF)]
)
def test_missing_state_never_implicitly_initializes(path, operation):
    with pytest.raises(RestoreStateError):
        operation(path)
    assert not path.exists()


@pytest.mark.parametrize("paused", [True, False])
@pytest.mark.parametrize(
    "cutoff",
    [datetime.min.replace(tzinfo=UTC), datetime.max.replace(tzinfo=UTC), CUTOFF],
)
def test_supported_datetime_range_round_trips(path, paused, cutoff):
    initialize_paused(path)
    resume(path, cutoff)
    if paused:
        pause(path)
    assert read_restore_state(path) == RestoreState(paused=paused, resume_cutoff=cutoff)


@pytest.mark.parametrize(
    "kind", ["valid", "corrupt", "directory", "symlink", "dangling"]
)
def test_initialize_never_overwrites_existing_path(path, tmp_path, kind):
    if kind == "valid":
        initialize_paused(path)
    elif kind == "corrupt":
        private_write(path, b"corrupt")
    elif kind == "directory":
        path.mkdir()
    else:
        target = tmp_path / "target"
        if kind == "symlink":
            private_write(target, b"unchanged")
        path.symlink_to(target)
    before = path.lstat()
    with pytest.raises(RestoreStateError):
        initialize_paused(path)
    assert path.lstat() == before
    assert not list(tmp_path.glob(".external-state.json.*"))


@pytest.mark.parametrize("kind", ["symlink", "directory", "fifo", "permissions"])
def test_read_and_updates_reject_unsafe_state(path, tmp_path, kind):
    if kind == "symlink":
        target = tmp_path / "target"
        private_write(target, document())
        path.symlink_to(target)
    elif kind == "directory":
        path.mkdir()
    elif kind == "fifo":
        os.mkfifo(path, 0o600)
    else:
        private_write(path, document())
        path.chmod(0o640)
    for operation in (read_restore_state, pause, lambda p: resume(p, CUTOFF)):
        with pytest.raises(RestoreStateError):
            operation(path)


@pytest.mark.parametrize("kind", ["symlink", "directory", "fifo", "permissions"])
def test_updates_reject_unsafe_lock(path, tmp_path, kind):
    initialize_paused(path)
    lock = path.with_name(path.name + ".lock")
    lock.unlink()  # Test-only corruption; real callers must never remove the lock.
    if kind == "symlink":
        lock.symlink_to(path)
    elif kind == "directory":
        lock.mkdir()
    elif kind == "fifo":
        os.mkfifo(lock, 0o600)
    else:
        lock.touch(mode=0o644)
    before = path.read_bytes()
    with pytest.raises(RestoreStateError):
        resume(path, CUTOFF)
    assert path.read_bytes() == before


def test_unreadable_state_returns_typed_error(path, monkeypatch):
    initialize_paused(path)
    real_open = os.open

    def denied(name, flags, *args, **kwargs):
        if name == path:
            raise PermissionError("test denial")
        return real_open(name, flags, *args, **kwargs)

    monkeypatch.setattr(os, "open", denied)
    with pytest.raises(RestoreStateError):
        read_restore_state(path)
    with pytest.raises(RestoreStateError):
        pause(path)


def fresh_read(path):
    code = """
import sys
sys.path.insert(0, sys.argv[1])
from pathlib import Path
from reminders.restore_state import read_restore_state
s = read_restore_state(Path(sys.argv[2]))
print(s.version, s.paused, s.resume_cutoff.isoformat() if s.resume_cutoff else None)
"""
    return subprocess.run(
        [sys.executable, "-I", "-c", code, str(SRC), str(path)],
        capture_output=True,
        text=True,
        check=True,
    ).stdout.strip()


def test_restart_and_sqlite_replacement_preserve_external_guard(path, tmp_path):
    database = tmp_path / "database.sqlite"
    backup = tmp_path / "older.sqlite"
    for db_path, label in ((database, "current"), (backup, "old")):
        with sqlite3.connect(db_path) as db:
            db.execute("CREATE TABLE marker (value TEXT)")
            db.execute("INSERT INTO marker VALUES (?)", (label,))
    initialize_paused(path)
    resume(path, CUTOFF)
    pause(path)
    os.replace(backup, database)
    assert fresh_read(path) == f"1 True {CUTOFF.isoformat()}"
    with sqlite3.connect(database) as db:
        assert db.execute("SELECT value FROM marker").fetchone() == ("old",)
    resume(path, CUTOFF + timedelta(seconds=1))
    assert fresh_read(path) == f"1 False {(CUTOFF + timedelta(seconds=1)).isoformat()}"


@pytest.mark.parametrize(
    "failure", ["temporary", "chmod", "write", "file_fsync", "replace"]
)
def test_failure_before_publication_preserves_old_state(
    path, tmp_path, monkeypatch, failure
):
    initialize_paused(path)
    resume(path, CUTOFF)
    before = path.read_bytes()

    def fail(*args, **kwargs):
        raise OSError("injected persistence failure")

    if failure == "temporary":
        monkeypatch.setattr(restore_state.tempfile, "mkstemp", fail)
    elif failure == "chmod":
        monkeypatch.setattr(os, "fchmod", fail)
    elif failure == "write":
        real_fdopen = os.fdopen

        class BrokenWriter:
            def __init__(self, fd):
                self.file = real_fdopen(fd, "wb")

            def __enter__(self):
                return self

            def __exit__(self, *args):
                self.file.close()

            def fileno(self):
                return self.file.fileno()

            write = fail

        monkeypatch.setattr(
            os,
            "fdopen",
            lambda fd, mode: (
                BrokenWriter(fd) if mode == "wb" else real_fdopen(fd, mode)
            ),
        )
    elif failure == "file_fsync":
        monkeypatch.setattr(os, "fsync", fail)
    else:
        monkeypatch.setattr(os, "replace", fail)
    with pytest.raises(RestoreStateError):
        pause(path)
    assert path.read_bytes() == before
    assert not list(tmp_path.glob(".external-state.json.*"))


def test_file_is_synced_before_atomic_publication_then_directory_synced(
    path, monkeypatch
):
    initialize_paused(path)
    events = []
    real_fsync, real_replace = os.fsync, os.replace

    def synced(fd):
        events.append("directory" if stat.S_ISDIR(os.fstat(fd).st_mode) else "file")
        real_fsync(fd)

    def published(source, destination):
        assert read_restore_state(path).paused  # Old snapshot is still complete.
        assert stat.S_IMODE(source.stat().st_mode) == 0o600
        real_replace(source, destination)
        assert read_restore_state(path).resume_cutoff == CUTOFF
        events.append("replace")

    monkeypatch.setattr(os, "fsync", synced)
    monkeypatch.setattr(os, "replace", published)
    resume(path, CUTOFF)
    assert events == ["file", "replace", "directory"]


def test_directory_fsync_failure_is_reported_even_after_publication(path, monkeypatch):
    initialize_paused(path)
    real_fsync = os.fsync

    def fail_directory(fd):
        if stat.S_ISDIR(os.fstat(fd).st_mode):
            raise OSError("directory sync failure")
        real_fsync(fd)

    monkeypatch.setattr(os, "fsync", fail_directory)
    with pytest.raises(RestoreStateError):
        resume(path, CUTOFF)
    # Publication happened; failure is not a promise of rollback/durability.
    assert read_restore_state(path) == RestoreState(paused=False, resume_cutoff=CUTOFF)


def test_initialization_link_failure_leaves_no_state_or_temporary(
    path, tmp_path, monkeypatch
):
    def fail(*args):
        raise OSError("link failure")

    monkeypatch.setattr(os, "link", fail)
    with pytest.raises(RestoreStateError):
        initialize_paused(path)
    assert not path.exists()
    assert not list(tmp_path.glob(".external-state.json.*"))


def test_concurrent_initialization_has_exactly_one_winner(path):
    def initialize(_):
        try:
            return initialize_paused(path)
        except RestoreStateError:
            return None

    with ThreadPoolExecutor(max_workers=8) as pool:
        results = list(pool.map(initialize, range(8)))
    assert results.count(RestoreState(paused=True)) == 1
    assert results.count(None) == 7
    assert read_restore_state(path).paused


def test_concurrent_pause_reads_after_resume_and_retains_new_cutoff(path, monkeypatch):
    initialize_paused(path)
    resume(path, CUTOFF)
    entered, release, pausing = Event(), Event(), Event()
    original_write = restore_state._write
    later = CUTOFF + timedelta(seconds=1)

    def delayed_write(target, state, **kwargs):
        if not state.paused:
            entered.set()
            assert release.wait(5)
        original_write(target, state, **kwargs)

    def pauser():
        pausing.set()
        return pause(path)

    monkeypatch.setattr(restore_state, "_write", delayed_write)
    with ThreadPoolExecutor(max_workers=2) as pool:
        resuming = pool.submit(resume, path, later)
        assert entered.wait(5)
        paused = pool.submit(pauser)
        assert pausing.wait(5)
        # Readers never wait on the writer and see the complete older snapshot.
        assert read_restore_state(path).resume_cutoff == CUTOFF
        release.set()
        assert resuming.result(timeout=5).resume_cutoff == later
        assert paused.result(timeout=5) == RestoreState(
            paused=True, resume_cutoff=later
        )
    assert read_restore_state(path) == RestoreState(paused=True, resume_cutoff=later)


def test_process_writer_lock_prevents_stale_resume(path):
    initialize_paused(path)
    lock = path.with_name(path.name + ".lock")
    import fcntl

    code = """
import sys
sys.path.insert(0, sys.argv[1])
from pathlib import Path
from datetime import datetime
from reminders.restore_state import resume, RestoreStateError
print('ready', flush=True)
try:
    resume(Path(sys.argv[2]), datetime.fromisoformat(sys.argv[3]))
except RestoreStateError:
    print('refused', flush=True)
else:
    print('resumed', flush=True)
"""
    with lock.open("r+b") as held:
        fcntl.flock(held, fcntl.LOCK_EX)
        child = subprocess.Popen(
            [sys.executable, "-I", "-c", code, str(SRC), str(path), CUTOFF.isoformat()],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        try:
            assert child.stdout.readline().strip() == "ready"
            assert child.poll() is None
            # Simulate publication while owning the same cross-process lock.
            later = CUTOFF + timedelta(seconds=1)
            restore_state._write(path, RestoreState(paused=False, resume_cutoff=later))
            fcntl.flock(held, fcntl.LOCK_UN)
            output, error = child.communicate(timeout=5)
            assert child.returncode == 0, error
            assert output.strip() == "refused"
        finally:
            if child.poll() is None:
                child.kill()
                child.communicate()
    assert read_restore_state(path).resume_cutoff == later

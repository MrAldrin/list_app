"""External restore guard, independent of SQLite and runtime scheduling.

The caller owns a trusted directory outside database backup/replacement paths.
Writers serialize through a persistent sibling lock, including initialization.
Readers may run concurrently: they see a complete old or new state. Missing,
invalid or unreadable state raises RestoreStateError; consumers must deny sends.
See docs/reminder-restore-state.md for the persistence and consumption contract.
"""

import fcntl
import json
import os
import re
import stat
import tempfile
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from pathlib import Path

_MAX_STATE_BYTES = 1024
_TIMESTAMP = re.compile(
    r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{6}Z"
)


class RestoreStateError(ValueError):
    """The external guard cannot safely be read or changed. Deny sends."""


def _require_utc(instant: datetime) -> None:
    if not isinstance(instant, datetime) or instant.utcoffset() != timedelta(0):
        raise RestoreStateError("Resume cutoff must be an aware UTC datetime")


@dataclass(frozen=True)
class RestoreState:
    """Validated guard snapshot; an unpaused state always has a UTC cutoff."""

    paused: bool
    resume_cutoff: datetime | None = None
    version: int = field(default=1, init=False)

    def __post_init__(self) -> None:
        if type(self.paused) is not bool:
            raise RestoreStateError("Paused must be a boolean")
        if self.resume_cutoff is not None:
            _require_utc(self.resume_cutoff)
            object.__setattr__(
                self, "resume_cutoff", self.resume_cutoff.astimezone(UTC)
            )
        elif not self.paused:
            raise RestoreStateError("Unpaused state requires a resume cutoff")


def _unique_fields(pairs: list[tuple[str, object]]) -> dict[str, object]:
    fields: dict[str, object] = {}
    for key, value in pairs:
        if key in fields:
            raise RestoreStateError("Duplicate restore-state field")
        fields[key] = value
    return fields


def _parse(raw: bytes) -> RestoreState:
    try:
        fields = json.loads(raw.decode("utf-8"), object_pairs_hook=_unique_fields)
        if type(fields) is not dict or set(fields) != {
            "version",
            "paused",
            "resume_cutoff",
        }:
            raise RestoreStateError("Unexpected restore-state fields")
        if type(fields["version"]) is not int or fields["version"] != 1:
            raise RestoreStateError("Unsupported restore-state version")
        cutoff = fields["resume_cutoff"]
        if cutoff is not None:
            if not isinstance(cutoff, str) or not _TIMESTAMP.fullmatch(cutoff):
                raise RestoreStateError("Invalid restore-state UTC cutoff")
            cutoff = datetime.fromisoformat(cutoff)
        return RestoreState(paused=fields["paused"], resume_cutoff=cutoff)
    except (ValueError, UnicodeError, RecursionError) as error:
        raise RestoreStateError("Invalid restore-state document") from error


@contextmanager
def _writer_lock(path: Path) -> Iterator[None]:
    # Never unlink this sidecar: locking a replaced inode would split writers.
    lock_path = path.with_name(f"{path.name}.lock")
    try:
        fd = os.open(
            lock_path,
            os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW | os.O_NONBLOCK,
            0o600,
        )
        with os.fdopen(fd, "r+b") as lock:
            info = os.fstat(lock.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_mode & 0o077:
                raise RestoreStateError("Restore-state lock must be a private file")
            fcntl.flock(lock.fileno(), fcntl.LOCK_EX)
            yield
    except OSError as error:
        raise RestoreStateError("Cannot lock external restore state") from error


def read_restore_state(path: Path) -> RestoreState:
    """Read fresh bounded state, never defaulting to permission to send.

    Reject symlinks, non-regular files and group/other permissions. The parent
    directory must already exist and be trusted; this helper does not create it.
    """
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(fd, "rb") as source:
            info = os.fstat(source.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_mode & 0o077:
                raise RestoreStateError("Restore state must be a private regular file")
            raw = source.read(_MAX_STATE_BYTES + 1)
        if len(raw) > _MAX_STATE_BYTES:
            raise RestoreStateError("Restore state exceeds size limit")
        return _parse(raw)
    except OSError as error:
        raise RestoreStateError("Cannot read external restore state") from error


def _write(path: Path, state: RestoreState, *, initialize: bool = False) -> None:
    cutoff = state.resume_cutoff
    raw = (
        json.dumps(
            {
                "version": state.version,
                "paused": state.paused,
                "resume_cutoff": (
                    cutoff.isoformat(timespec="microseconds").replace("+00:00", "Z")
                    if cutoff is not None
                    else None
                ),
            },
            separators=(",", ":"),
        )
        + "\n"
    ).encode("utf-8")
    temporary: Path | None = None
    try:
        # Same directory keeps publication atomic and on the same filesystem.
        fd, name = tempfile.mkstemp(prefix=f".{path.name}.", dir=path.parent)
        temporary = Path(name)
        with os.fdopen(fd, "wb") as target:
            os.fchmod(target.fileno(), 0o600)
            target.write(raw)
            target.flush()
            os.fsync(target.fileno())
        if initialize:
            # link is exclusive: even an existing corrupt file is not replaced.
            os.link(temporary, path)
            temporary.unlink()
        else:
            os.replace(temporary, path)
        temporary = None
        directory = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)
    except OSError as error:
        raise RestoreStateError("Cannot persist external restore state") from error
    finally:
        if temporary is not None:
            try:
                temporary.unlink(missing_ok=True)
            except OSError as error:
                raise RestoreStateError(
                    "Cannot remove restore-state temporary file"
                ) from error


def initialize_paused(path: Path) -> RestoreState:
    """Explicitly create a new paused guard; refuse every existing path."""
    with _writer_lock(path):
        state = RestoreState(paused=True)
        _write(path, state, initialize=True)
        return state


def pause(path: Path) -> RestoreState:
    """Pause an existing valid guard without forgetting its previous cutoff."""
    with _writer_lock(path):
        previous = read_restore_state(path)
        state = RestoreState(paused=True, resume_cutoff=previous.resume_cutoff)
        _write(path, state)
        return state


def resume(path: Path, cutoff: datetime) -> RestoreState:
    """Explicitly resume with a UTC cutoff, never moving the cutoff backward.

    No clock is sampled here. The caller supplies the approved resume instant.
    Equal cutoffs are allowed; even repeated resumes validate the on-disk guard.
    """
    _require_utc(cutoff)
    with _writer_lock(path):
        previous = read_restore_state(path)
        if previous.resume_cutoff is not None and cutoff < previous.resume_cutoff:
            raise RestoreStateError("Resume cutoff cannot move backward")
        state = RestoreState(paused=False, resume_cutoff=cutoff)
        _write(path, state)
        return state

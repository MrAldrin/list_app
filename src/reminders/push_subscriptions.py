"""Installation-owned Web Push storage. Not installed by the migration runner.

Call every *_locked function inside the existing database transaction/lock.
`create_schema_locked` is local, testable DDL for predecessor reconciliation,
not a production migration. No function sends, resolves DNS, enrolls or renews
identity. Endpoint ownership survives rotation/disable as a hash-only tombstone;
only installation deletion releases it. Secrets never belong in views or ops.
"""

import hashlib
from dataclasses import dataclass
from datetime import timedelta
from urllib.parse import urlsplit, urlunsplit

from database_setup import db
from reminders import identity
from reminders.push_transport import PushSubscription

# Bound registrations and no-op stops across rooms and tabs. Effective privacy
# stops and replays are exempt; re-enabling always requires a counted registration.
MAX_MUTATIONS_PER_HOUR = 20


class SubscriptionOwnedError(ValueError):
    """This endpoint is unavailable. Never identify its owner or echo input."""


class SubscriptionRateError(ValueError):
    """The installation's mutation window is full."""


def create_schema_locked() -> None:
    """Create only this lane's tables/index, inside a caller-held transaction."""
    statements = (
        """CREATE TABLE reminder_push_devices (
            installation_id INTEGER PRIMARY KEY
                REFERENCES reminder_installations(id) ON DELETE CASCADE,
            revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0),
            key_version INTEGER NOT NULL DEFAULT 0 CHECK (key_version >= 0),
            window_started_at TEXT,
            mutation_count INTEGER NOT NULL DEFAULT 0 CHECK (mutation_count >= 0)
        )""",
        """CREATE TABLE reminder_push_subscriptions (
            id INTEGER PRIMARY KEY,
            installation_id INTEGER NOT NULL
                REFERENCES reminder_push_devices(installation_id) ON DELETE CASCADE,
            endpoint_hash TEXT NOT NULL UNIQUE,
            endpoint TEXT,
            p256dh TEXT,
            auth TEXT,
            active INTEGER NOT NULL CHECK (active IN (0, 1)),
            key_version INTEGER NOT NULL CHECK (key_version >= 1),
            updated_at TEXT NOT NULL,
            CHECK ((active = 1 AND endpoint IS NOT NULL AND p256dh IS NOT NULL
                    AND auth IS NOT NULL)
                OR (active = 0 AND endpoint IS NULL AND p256dh IS NULL AND auth IS NULL))
        )""",
        """CREATE UNIQUE INDEX idx_reminder_push_active_device
            ON reminder_push_subscriptions(installation_id) WHERE active = 1""",
        """CREATE TABLE reminder_push_channels (
            installation_id INTEGER NOT NULL,
            room_id INTEGER NOT NULL,
            enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
            revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
            PRIMARY KEY (installation_id, room_id),
            FOREIGN KEY (installation_id, room_id)
                REFERENCES reminder_enrollments(installation_id, room_id)
                ON DELETE CASCADE
        )""",
    )
    for statement in statements:
        db.execute(statement)


def canonical_subscription(subscription: PushSubscription) -> PushSubscription:
    """The transport validates URLs/keys; explicit :443 is the same endpoint."""
    parts = urlsplit(subscription.endpoint)
    endpoint = urlunsplit((parts.scheme, parts.hostname or "", parts.path, "", ""))
    return PushSubscription(endpoint, subscription.p256dh, subscription.auth)


def _device_locked(installation_id: int) -> tuple[int, int]:
    row = db.execute(
        "SELECT revision, key_version FROM reminder_push_devices "
        "WHERE installation_id = ?",
        (installation_id,),
    ).fetchone()
    return (row[0], row[1]) if row else (0, 0)


def _channel_locked(installation_id: int, room_id: int) -> tuple[int, bool]:
    row = db.execute(
        "SELECT revision, enabled FROM reminder_push_channels "
        "WHERE installation_id = ? AND room_id = ?",
        (installation_id, room_id),
    ).fetchone()
    return (row[0], bool(row[1])) if row else (0, False)


def _active_locked(installation_id: int):
    return db.execute(
        "SELECT id, endpoint, p256dh, auth, key_version "
        "FROM reminder_push_subscriptions WHERE installation_id = ? AND active = 1",
        (installation_id,),
    ).fetchone()


def view_locked(installation_id: int, room_id: int) -> dict[str, int | bool | str]:
    """Only safe own-device/room metadata, with live computed grant state."""
    revision, key_version = _device_locked(installation_id)
    room_revision, enabled = _channel_locked(installation_id, room_id)
    state = identity.saved_grant_state_locked(installation_id, room_id)
    subscribed = _active_locked(installation_id) is not None
    return {
        "device_revision": revision,
        "room_revision": room_revision,
        "key_version": key_version,
        "subscribed": subscribed,
        "room_enabled": enabled,
        "grant_state": state,
        "effective": subscribed and enabled and state == identity.STATUS_ACTIVE,
    }


def count_mutation_locked(installation_id: int) -> None:
    """Reserve a durable mutation slot; rollback on a failed operation."""
    db.execute(
        "INSERT OR IGNORE INTO reminder_push_devices (installation_id) VALUES (?)",
        (installation_id,),
    )
    started, count = db.execute(
        "SELECT window_started_at, mutation_count FROM reminder_push_devices "
        "WHERE installation_id = ?",
        (installation_id,),
    ).fetchone()
    now = identity.current_time()
    if started is None or started <= identity.stamp(now - timedelta(hours=1)):
        started, count = identity.stamp(now), 0
    if count >= MAX_MUTATIONS_PER_HOUR:
        raise SubscriptionRateError("Subscription changes are temporarily limited")
    db.execute(
        "UPDATE reminder_push_devices SET window_started_at = ?, mutation_count = ? "
        "WHERE installation_id = ?",
        (started, count + 1, installation_id),
    )


def register_locked(
    installation_id: int, room_id: int, subscription: PushSubscription
) -> None:
    """Rotate only own endpoint and enable only this room. Caller checks auth/revisions.

    Other rooms retain their choices. An endpoint owned by another installation,
    including an inactive endpoint, cannot be inspected, transferred or replaced.
    """
    subscription = canonical_subscription(subscription)
    digest = hashlib.sha256(subscription.endpoint.encode()).hexdigest()
    existing = db.execute(
        "SELECT installation_id FROM reminder_push_subscriptions WHERE endpoint_hash = ?",
        (digest,),
    ).fetchone()
    if existing is not None and existing[0] != installation_id:
        raise SubscriptionOwnedError("Subscription unavailable")
    active = _active_locked(installation_id)
    changed = active is None or tuple(active[1:4]) != (
        subscription.endpoint,
        subscription.p256dh,
        subscription.auth,
    )
    if changed:
        _retire_locked(installation_id)
        db.execute(
            "UPDATE reminder_push_devices SET key_version = key_version + 1 "
            "WHERE installation_id = ?",
            (installation_id,),
        )
        key_version = _device_locked(installation_id)[1]
        db.execute(
            """INSERT INTO reminder_push_subscriptions
                (installation_id, endpoint_hash, endpoint, p256dh, auth, active,
                 key_version, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)
                ON CONFLICT(endpoint_hash) DO UPDATE SET endpoint = excluded.endpoint,
                    p256dh = excluded.p256dh, auth = excluded.auth, active = 1,
                    key_version = excluded.key_version, updated_at = excluded.updated_at
            """,
            (
                installation_id,
                digest,
                subscription.endpoint,
                subscription.p256dh,
                subscription.auth,
                key_version,
                identity.stamp(identity.current_time()),
            ),
        )
    db.execute(
        "UPDATE reminder_push_devices SET revision = revision + 1 "
        "WHERE installation_id = ?",
        (installation_id,),
    )
    _set_channel_locked(installation_id, room_id, True)


def _set_channel_locked(installation_id: int, room_id: int, enabled: bool) -> None:
    db.execute(
        """INSERT INTO reminder_push_channels (installation_id, room_id, enabled)
           VALUES (?, ?, ?) ON CONFLICT(installation_id, room_id)
           DO UPDATE SET enabled = excluded.enabled, revision = revision + 1""",
        (installation_id, room_id, int(enabled)),
    )


def disable_room_locked(installation_id: int, room_id: int) -> None:
    """Opt out only this room; never unsubscribe another enrolled room."""
    _set_channel_locked(installation_id, room_id, False)


def _retire_locked(installation_id: int) -> None:
    db.execute(
        "UPDATE reminder_push_subscriptions SET active = 0, endpoint = NULL, "
        "p256dh = NULL, auth = NULL, updated_at = ? "
        "WHERE installation_id = ? AND active = 1",
        (identity.stamp(identity.current_time()), installation_id),
    )


def device_stop_needed_locked(installation_id: int) -> bool:
    """A stop is effective if any endpoint or room channel is still enabled."""
    return (
        _active_locked(installation_id) is not None
        or db.execute(
            "SELECT 1 FROM reminder_push_channels "
            "WHERE installation_id = ? AND enabled = 1 LIMIT 1",
            (installation_id,),
        ).fetchone()
        is not None
    )


def disable_device_locked(installation_id: int) -> None:
    """Stop all phone channels of this installation, without reading other rooms."""
    # A first stop still advances the device revision, even without a subscription.
    db.execute(
        "INSERT OR IGNORE INTO reminder_push_devices (installation_id) VALUES (?)",
        (installation_id,),
    )
    _retire_locked(installation_id)
    db.execute(
        "UPDATE reminder_push_devices SET revision = revision + 1 "
        "WHERE installation_id = ?",
        (installation_id,),
    )
    db.execute(
        "UPDATE reminder_push_channels SET enabled = 0, revision = revision + 1 "
        "WHERE installation_id = ?",
        (installation_id,),
    )


@dataclass(frozen=True, slots=True, repr=False)
class DispatchSubscription:
    """Server-only snapshot; caller must still recheck all dispatch eligibility.

    Capture under the DB lock, send outside it. No lease/outbox/retry authority.
    """

    subscription_id: int
    key_version: int
    subscription: PushSubscription

    def __repr__(self) -> str:
        return "DispatchSubscription(<redacted>)"


def for_dispatch_locked(
    installation_id: int, room_id: int
) -> DispatchSubscription | None:
    """Return secrets only for an enabled room with a currently active saved grant."""
    if not _channel_locked(installation_id, room_id)[1]:
        return None
    if (
        identity.saved_grant_state_locked(installation_id, room_id)
        != identity.STATUS_ACTIVE
    ):
        return None
    row = _active_locked(installation_id)
    if row is None:
        return None
    return DispatchSubscription(row[0], row[4], PushSubscription(*row[1:4]))


def invalidate_locked(
    installation_id: int, subscription_id: int, key_version: int
) -> bool:
    """Apply a 404/410 only to the exact attempted version; stale results are inert."""
    row = _active_locked(installation_id)
    if row is None or (row[0], row[4]) != (subscription_id, key_version):
        return False
    disable_device_locked(installation_id)
    return True

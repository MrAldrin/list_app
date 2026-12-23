"""Independent wire-format expectations for the real Bun server tests."""

import hashlib
import hmac
import os
import secrets
import sqlite3
import time

API_VERSION = 4
API_VERSION_HEADER = "X-Api-Version"
PLAIN_LAST_ROOM_COOKIE = "listapp-last-room"
LAST_ROOM_COOKIE = "__Host-" + PLAIN_LAST_ROOM_COOKIE


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def plain_token_cookie_name(slug: str) -> str:
    return "listapp-room-" + token_hash(slug)


def item_name_key(name: str) -> str:
    return name.strip().lower()


def register_sqlite_item_name_key(db: sqlite3.Connection) -> None:
    db.create_function("listr_normalize_item_name", 1, str.strip, deterministic=True)
    db.create_function("listr_item_name_key", 1, item_name_key, deterministic=True)


def issue_admin_token(now: float | None = None) -> str:
    expiry = int(time.time() if now is None else now) + 1800
    payload = f"v2.{expiry}.{secrets.token_hex(16)}"
    key = hashlib.scrypt(
        os.environ["APP_PASSWORD"].encode(),
        salt=b"listr-admin-cookie-v2",
        n=65536,
        r=8,
        p=1,
        dklen=32,
        maxmem=128 * 1024 * 1024,
    )
    signature = hmac.digest(
        key, b"listapp-admin-session\0" + payload.encode(), "sha256"
    )
    return f"{payload}.{signature.hex()}"

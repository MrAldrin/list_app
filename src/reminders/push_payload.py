"""Pure checks shared by the reminder payload builder and validator."""

import re
from typing import Any, cast
from urllib.parse import quote, unquote

GROUP_ID = re.compile(r"[A-Za-z0-9_-]{24}\Z")
GENERIC_TITLE = "ListR"
GENERIC_BODY = "You have reminders. Open ListR."

# ECMAScript String.trim whitespace, which differs from Python's str.strip.
_JS_WHITESPACE = "\u0009\u000a\u000b\u000c\u000d\u0020\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff"


def _utf16_length(value: str) -> int:
    return len(value.encode("utf-16-le", errors="surrogatepass")) // 2


def _text(value: object, maximum: int) -> bool:
    return (
        isinstance(value, str)
        and bool(value)
        and value.strip(_JS_WHITESPACE) == value
        and _utf16_length(value) <= maximum
        and not any(ord(char) < 32 or ord(char) == 127 for char in value)
    )


def _room_path(path: str) -> bool:
    if not path.startswith("/room/"):
        return False
    segment = path[len("/room/") :]
    try:
        slug = unquote(segment, encoding="utf-8", errors="strict")
        return (
            bool(slug)
            and _utf16_length(slug) <= 256
            and slug not in (".", "..")
            and not any(char in slug for char in "/\\%?#")
            and not any(ord(char) < 32 or ord(char) == 127 for char in slug)
            and quote(slug, safe="~!*'()-._") == segment
        )
    except (UnicodeError, ValueError):
        return False


def _canonical_origin(origin: object) -> bool:
    if not isinstance(origin, str) or not origin.startswith("https://"):
        return False
    authority = origin[8:]
    host, sep, port = authority.partition(":")
    if sep and (
        not port.isascii()
        or not port.isdecimal()
        or port.startswith("0")
        or not 1 <= int(port) <= 65535
        or port == "443"
    ):
        return False
    if len(host) > 253:
        return False
    labels = host.split(".")
    if len(labels) < 2 or not re.fullmatch(r"[a-z][a-z0-9-]*", labels[-1]):
        return False
    for label in labels:
        if len(label) > 63 or not re.fullmatch(
            r"[a-z0-9](?:[a-z0-9-]*[a-z0-9])?", label
        ):
            return False
        if label.startswith("xn--"):
            return False
    return True


def safe_reminder_target(value: object, origin: str) -> str | None:
    if not isinstance(value, str):
        return None
    path = value[len(origin) :] if value.startswith(origin) else value
    if path != "/" and not _room_path(path):
        return None
    return origin + path


def build_reminder_envelope(
    *,
    origin: str,
    target: str,
    id: str,
    private_content: dict[str, str] | None = None,
    allow_private: bool = False,
) -> dict:
    if not _canonical_origin(origin):
        raise ValueError("Invalid canonical origin")
    navigate = safe_reminder_target(target, origin)
    if navigate is None or not isinstance(id, str) or not GROUP_ID.fullmatch(id):
        raise ValueError("Invalid reminder target or group")
    if type(allow_private) is not bool:
        raise ValueError("Invalid private reminder opt-in")
    if private_content is not None and (
        allow_private is not True
        or not isinstance(private_content, dict)
        or not _text(private_content.get("title"), 80)
        or not _text(private_content.get("body"), 240)
    ):
        raise ValueError("Invalid private reminder content")
    return {
        "web_push": 8030,
        "notification": {
            "title": private_content["title"]
            if private_content is not None
            else GENERIC_TITLE,
            "body": private_content["body"]
            if private_content is not None
            else GENERIC_BODY,
            "navigate": navigate,
            "tag": id,
            "data": {
                "version": 1,
                "id": id,
                "privacy": "private" if private_content is not None else "generic",
            },
        },
    }


def parse_reminder_envelope(value: object, origin: str) -> dict | None:
    if (
        not isinstance(value, dict)
        or type(value.get("web_push")) not in (int, float)
        or value.get("web_push") != 8030
    ):
        return None
    value = cast(dict[str, Any], value)
    n = value.get("notification")
    if not isinstance(n, dict):
        return None
    n = cast(dict[str, Any], n)
    data = n.get("data")
    if not isinstance(data, dict):
        return None
    data = cast(dict[str, Any], data)
    if (
        type(data.get("version")) not in (int, float)
        or data["version"] != 1
        or data.get("privacy") not in ("generic", "private")
        or not isinstance(data.get("id"), str)
        or n.get("tag") != data["id"]
    ):
        return None
    if not isinstance(n.get("navigate"), str):
        return None
    if data["privacy"] == "private" and (
        not isinstance(n.get("title"), str) or not isinstance(n.get("body"), str)
    ):
        return None
    try:
        built = build_reminder_envelope(
            origin=origin,
            target=n["navigate"],
            id=data["id"],
            private_content={"title": n["title"], "body": n["body"]}
            if data["privacy"] == "private"
            else None,
            allow_private=True,
        )
    except ValueError:
        return None
    if (
        n.get("title") != built["notification"]["title"]
        or n.get("body") != built["notification"]["body"]
    ):
        return None
    return built

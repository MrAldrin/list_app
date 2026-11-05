"""Pure payload checks use the worker's JavaScript string and URL conventions."""

import pytest

from reminders.push_payload import _room_path, _text, _utf16_length


@pytest.mark.parametrize(
    ("path", "expected"),
    [
        ("/room/kitchen-123abc", True),
        ("/room/%C3%A5", True),
        ("/room/%F0%9F%98%80", True),
        ("/room/%61", False),
        ("/room/a%2Fb", False),
        ("/room/a%252Fb", False),
        ("/room/%FF", False),
        ("/room/..", False),
        ("/room/", False),
    ],
)
def test_room_path(path: str, expected: bool) -> None:
    assert _room_path(path) is expected


def test_text_uses_javascript_utf16_and_trim() -> None:
    assert _utf16_length("😀") == 2
    assert _text("😀" * 40, 80)
    assert not _text("😀" * 41, 80)
    assert not _text("\ufeffx", 80)
    assert _text("\x85x", 80)  # Python strips this; JavaScript does not.
    assert not _text("x\n", 80)


def test_shared_builder_fixtures() -> None:
    import json
    from pathlib import Path

    from reminders.push_payload import build_reminder_envelope, parse_reminder_envelope

    fixtures = json.loads(
        (Path(__file__).parent / "reminder_push_payload_fixtures.json").read_text()
    )
    for case in fixtures:
        inp = case["input"]
        kwargs = {
            "origin": inp["origin"],
            "target": inp["target"],
            "id": inp["id"],
        }
        if "privateContent" in inp:
            kwargs["private_content"] = inp["privateContent"]
        if "allowPrivate" in inp:
            kwargs["allow_private"] = inp["allowPrivate"]
        if case["expected"] is None:
            with pytest.raises(ValueError, match="Invalid"):
                build_reminder_envelope(**kwargs)
        else:
            built = build_reminder_envelope(**kwargs)
            assert built == case["expected"], case["name"]
            assert parse_reminder_envelope(built, inp["origin"]) == built


def test_shared_parser_fixtures() -> None:
    import json
    from pathlib import Path

    from reminders.push_payload import parse_reminder_envelope

    fixtures = json.loads(
        (Path(__file__).parent / "reminder_push_parse_fixtures.json").read_text()
    )
    for case in fixtures:
        assert (
            parse_reminder_envelope(case["value"], "https://list.test")
            == case["expected"]
        ), case["name"]

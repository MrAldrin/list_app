"""Tag and visibility obligations against Bun HTTP routes and disposable SQLite."""

import sqlite3
from contextlib import closing

import pytest
from test_typescript_room_feed import (
    add_item,
    apply,
    create_list,
    feed,
)
from test_typescript_room_ops import answer, member, op, reused

from conftest import TestServer

pytestmark = pytest.mark.own_server


def test_tag_toggle_replay_and_retention(server: TestServer) -> None:
    # SetItemTag, ChangeOrUndo, ApplyOnce, AnswerRetention.
    room = f"/api/v1/rooms/{server.room_slug}"
    path = f"{room}/ops"
    with member(server) as client:
        uid = create_list(client, room)["result"]["list_uid"]
        item = add_item(client, room, uid, "milk")
        target = {"list_uid": uid, "item_uid": item, "tag": "Market"}
        turn_on = op("item.toggle_tag", **target, active=True)
        applied = answer(client, path, turn_on)
        assert applied["result"]["changed_seq"] == applied["seq"]
        assert (
            apply(client, room, "item.toggle_tag", **target, active=True)["seq"]
            == applied["seq"]
        )
        toggle = op("item.toggle_tag", **target)
        off = answer(client, path, toggle)
        assert feed(client, room, applied["seq"])["items"][0]["tags"] == []
        assert answer(client, path, toggle) == off
        assert (
            answer(client, path, turn_on) == applied
        )  # Replay does not turn it on again.
        reused(client, path, toggle | {"active": True})
        reused(client, path, toggle | {"active": None})
        assert feed(client, room, off["seq"])["items"] == []

    server.stop()
    with closing(sqlite3.connect(server.database)) as db, db:
        db.execute(
            "UPDATE processed_ops SET created_at = '2000-01-01' WHERE op_id = ?",
            (toggle["op_id"],),
        )
    server.start()
    with member(server) as client:
        assert not server.query(
            "SELECT 1 FROM processed_ops WHERE op_id = ?", (toggle["op_id"],)
        )
        assert answer(client, path, turn_on) == applied
        assert answer(client, path, toggle)["seq"] > off["seq"]
        assert feed(client, room, off["seq"])["items"][0]["tags"] == ["Market"]

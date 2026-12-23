"""Room feed obligations over HTTP, using only disposable SQLite databases."""

import sqlite3
from contextlib import closing
from pathlib import Path
from typing import Any

import httpx2 as httpx
import pytest
from test_typescript_room_ops import answer, copy_db, member, op

from conftest import TestServer

pytestmark = pytest.mark.own_server


def feed(client: httpx.Client, room: str, since: int) -> dict[str, Any]:
    response = client.get(f"{room}/changes", params={"since": since})
    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "no-store"
    return response.json()


def apply(client: httpx.Client, room: str, kind: str, **fields: Any) -> dict[str, Any]:
    result = answer(client, f"{room}/ops", op(kind, **fields))
    assert result["status"] == "applied", result
    return result


def create_list(client: httpx.Client, room: str, name: str = "Shop") -> dict[str, Any]:
    return apply(client, room, "list.create", name=name)


def add_item(client: httpx.Client, room: str, list_uid: str, name: str) -> str:
    return apply(client, room, "item.add", list_uid=list_uid, name=name)["result"][
        "item_uid"
    ]


def test_pruned_prefix_recovers_without_moving_the_cursor(
    server: TestServer,
) -> None:
    # An old cursor gets a full snapshot; at the floor, a delta is enough.
    room = f"/api/v1/rooms/{server.room_slug}"
    with member(server) as client:
        list_uid = create_list(client, room)["result"]["list_uid"]
        milk, bread, eggs = [
            add_item(client, room, list_uid, name) for name in ("milk", "bread", "eggs")
        ]
        before = feed(client, room, 0)["seq"]
        delete_seqs = [
            apply(client, room, "item.delete", list_uid=list_uid, item_uid=uid)["seq"]
            for uid in (milk, bread, eggs)
        ]
        _, floor, current = delete_seqs
        assert [row["uid"] for row in feed(client, room, before)["deletions"]] == [
            milk,
            bread,
            eggs,
        ]
        server.stop()
        with closing(sqlite3.connect(server.database)) as db, db:
            db.execute(
                "UPDATE deletions SET created_at = strftime('%Y-%m-%dT%H:%M:%fZ','now','-91 days') WHERE uid=?",
                (bread,),
            )
            db.execute(
                "UPDATE deletions SET created_at = strftime('%Y-%m-%dT%H:%M:%fZ','now','-89 days') WHERE uid=?",
                (eggs,),
            )
        server.start()
        assert server.query("SELECT uid FROM deletions") == [(eggs,)]
        assert server.query("SELECT list_uid, changed_seq FROM share_seq_floors") == [
            (list_uid, floor)
        ]
        assert server.query("SELECT deletions_pruned_seq FROM rooms") == [(floor,)]
        recovered = feed(client, room, before)
        assert recovered == feed(client, room, 0)
        assert (
            recovered["seq"] == current
            and recovered["full"]
            and recovered["deletions"] == []
        )
        assert [row["uid"] for row in recovered["lists"]] == [list_uid]
        delta = feed(client, room, floor)
        assert delta["seq"] == current and not delta["full"]
        assert delta["deletions"] == [{"kind": "item", "uid": eggs}]


def test_sync_reads_on_the_same_existing_data(tmp_path: Path) -> None:
    """Compare a few room reads, not the servers or their whole API."""
    for directory in (tmp_path / "original", tmp_path / "bun"):
        directory.mkdir()
    reference = TestServer(tmp_path / "original")
    bun = TestServer(tmp_path / "bun")
    try:
        reference.start()
        room = f"/api/v1/rooms/{reference.room_slug}"
        with member(reference) as py:
            list_uid = create_list(py, room)["result"]["list_uid"]
            legacy = add_item(py, room, list_uid, "legacy")
            kept = add_item(py, room, list_uid, "kept")
            gone = add_item(py, room, list_uid, "gone")
            before = feed(py, room, 0)["seq"]
            apply(py, room, "item.delete", list_uid=list_uid, item_uid=gone)
            renamed = apply(py, room, "room.rename", name="Pantry")["seq"]
            # Model rows carried through a migration, including lenient stored fields.
            with closing(sqlite3.connect(reference.database)) as db, db:
                db.execute(
                    "UPDATE lists SET changed_seq=0,list_tags=?,tag_colors=? WHERE uid=?",
                    ('["Zoo",2,"apple","Apple"]', '{"Zoo":2}', list_uid),
                )
                [(guard,)] = db.execute(
                    "SELECT sql FROM sqlite_master WHERE name='items_field_rules_update'"
                ).fetchall()
                db.execute("DROP TRIGGER items_field_rules_update")
                db.execute(
                    "UPDATE items SET changed_seq=0, quantity=NULL, description=NULL, "
                    "done=1, completed_at='not a date', active_tags='bad json', added_at=NULL "
                    "WHERE uid=?",
                    (legacy,),
                )
                db.execute(guard)
                db.execute(
                    "UPDATE items SET done=1, completed_at='2024-11-06 08:30:11.123456+01:00', "
                    'active_tags=\'["Zoo",1,"apple"]\' WHERE uid=?',
                    (kept,),
                )
            copy_db(reference, bun)
            bun.start()
            with member(bun) as client:
                full = feed(client, room, 0)
                assert full["lists"][0]["changed_seq"] == 0
                assert full["lists"][0]["tags"] == ["apple", "Apple", "Zoo"]
                old, done = full["items"]
                assert old["uid"] == legacy and old["changed_seq"] == 0
                assert (
                    old["quantity"],
                    old["description"],
                    old["tags"],
                    old["completed_at"],
                ) == (1, "", [], None)
                assert (
                    done["uid"] == kept
                    and done["completed_at"] == "2024-11-06T07:30:11.123456Z"
                )
                assert feed(client, room, before)["deletions"] == [
                    {"kind": "item", "uid": gone}
                ]
                assert feed(client, room, renamed)["full"] is False
                for since in (0, before, renamed, full["seq"], full["seq"] + 1):
                    assert feed(client, room, since) == feed(py, room, since)
                newer = apply(py, room, "room.rename", name="After backup")["seq"]
                assert newer > full["seq"]
                # The client's cursor came from a later write than the Bun copy has.
                assert feed(client, room, newer) == full
    finally:
        bun.stop()
        reference.stop()

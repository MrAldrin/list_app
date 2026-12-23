"""Room operations over HTTP. Use disposable databases only."""

import sqlite3
import subprocess
from collections.abc import Iterator
from contextlib import closing, contextmanager
from pathlib import Path
from typing import Any
from uuid import uuid4

import httpx2 as httpx
import pytest

from conftest import TestServer

pytestmark = pytest.mark.own_server


@contextmanager
def member(server: TestServer) -> Iterator[httpx.Client]:
    [(slug,)] = server.query("SELECT slug FROM rooms")
    with httpx.Client(base_url=server.url, headers={"Origin": server.url}) as client:
        response = client.post(
            f"/api/v1/rooms/{slug}/session",
            json={"password": server.password},
        )
        response.raise_for_status()
        yield client


def op(kind: str, **fields: Any) -> dict[str, Any]:
    return {"type": kind, "op_id": str(uuid4()), **fields}


def answer(client: httpx.Client, path: str, body: dict[str, Any]) -> dict[str, Any]:
    response = client.post(path, json=body)
    assert response.status_code == 200, response.text
    return response.json()


def reused(client: httpx.Client, path: str, body: dict[str, Any]) -> None:
    response = client.post(path, json=body)
    assert response.status_code == 409, response.text
    assert response.json()["error"]["code"] == "op_id_reused"


def copy_db(source: TestServer, target: TestServer) -> None:
    with (
        closing(sqlite3.connect(source.database)) as original,
        closing(sqlite3.connect(target.database)) as copy,
    ):
        original.backup(copy)


def test_legacy_answer_is_not_replayed_and_expired_rows_are_pruned(
    server: TestServer,
) -> None:
    # obligation: rule-success.ReplaySameOp
    # obligation: rule-success.RefuseReusedOpId
    path = f"/api/v1/rooms/{server.room_slug}/ops"
    legacy = op("room.rename", name="Kitchen")
    with closing(sqlite3.connect(server.database)) as db, db:
        db.execute(
            "INSERT INTO processed_ops(op_id,room_id,request_hash,response_json) SELECT ?,id,?,'{}' FROM rooms",
            (legacy["op_id"], "0" * 64),
        )
        db.execute(
            "INSERT INTO processed_ops(op_id,room_id,request_hash,response_json,created_at) SELECT ?,id,'old','{}','2000-01-01' FROM rooms",
            (str(uuid4()),),
        )
    server.restart()
    assert server.query("SELECT op_id FROM processed_ops") == [(legacy["op_id"],)]
    with member(server) as client:
        reused(client, path, legacy)
        assert server.query("SELECT name FROM rooms") == [("Home",)]
        new = op("room.rename", name="Pantry")
        expected = answer(client, path, new)
        assert expected["status"] == "applied"
        assert answer(client, path, dict(reversed(new.items()))) == expected
        reused(client, path, new | {"op_id": new["op_id"].replace("-", "")})


def test_server_never_creates_a_missing_database(tmp_path: Path) -> None:
    server = TestServer(tmp_path)
    # Bypass TestServer.start(), which intentionally creates the fixture.
    result = subprocess.run(
        ["bun", "--no-env-file", str(server.entry)],
        cwd=tmp_path,
        env=server.env,
        timeout=10,
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode != 0
    assert "unable to open database file" in result.stderr
    assert not server.database.exists()


@pytest.mark.parametrize("version", [None, "17.0.0"])
def test_unsupported_name_key_version_stops_before_writes(
    server: TestServer, version: str | None
) -> None:
    server.stop()
    with closing(sqlite3.connect(server.database)) as db, db:
        if version is None:
            db.execute("DELETE FROM item_name_key_metadata")
        else:
            db.execute(
                "UPDATE item_name_key_metadata SET unicode_version=?", (version,)
            )
        db.execute(
            "INSERT INTO processed_ops(op_id,room_id,request_hash,response_json,created_at) SELECT ?,id,'legacy','{}','2000-01-01' FROM rooms",
            (str(uuid4()),),
        )
    stored = server.query("SELECT * FROM processed_ops")
    with pytest.raises(RuntimeError, match="Unsupported item-name key version"):
        server.start()
    assert server.query("SELECT * FROM processed_ops") == stored

"""Uninstalled subscription foundation, using real identity and disposable SQLite."""

import base64
from datetime import UTC, datetime, timedelta

import pytest
from api_helpers import create_list, new_id
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec
from fastapi import FastAPI
from fastapi.testclient import TestClient

import main
from api import register_api
from api.push_subscriptions import router
from database_crud import transaction
from database_setup import db
from reminders import identity
from reminders import push_subscriptions as store

PUSH = "/api/v1/rooms/{}/reminders/push"
ENDPOINT = "https://fcm.googleapis.com/fcm/send/fake"


def b64(data):
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


@pytest.fixture
def subscription():
    public = (
        ec.generate_private_key(ec.SECP256R1())
        .public_key()
        .public_bytes(
            serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint
        )
    )
    return {"endpoint": ENDPOINT, "p256dh": b64(public), "auth": b64(b"a" * 16)}


@pytest.fixture
def app_client(room):
    _, slug, _ = room
    with transaction(write=True):
        store.create_schema_locked()
    app = FastAPI()
    register_api(app)
    app.include_router(router, prefix="/api/v1")
    client = TestClient(
        app, base_url="https://testserver", headers={"Origin": "https://testserver"}
    )
    assert (
        client.post(
            f"/api/v1/rooms/{slug}/session", json={"password": "pw"}
        ).status_code
        == 200
    )
    assert (
        client.post(
            f"/api/v1/rooms/{slug}/reminders/enrollment",
            json={"op_id": new_id(), "timezone": "UTC"},
        ).status_code
        == 200
    )
    yield slug, client
    db.rollback()
    with transaction(write=True):
        db.execute("DROP TABLE reminder_push_channels")
        db.execute("DROP TABLE reminder_push_subscriptions")
        db.execute("DROP TABLE reminder_push_devices")


def register(client, slug, subscription, device=0, room=0, op=None):
    return client.put(
        PUSH.format(slug),
        json={
            "op_id": op or new_id(),
            "base_device_revision": device,
            "base_room_revision": room,
            **subscription,
        },
    )


def test_router_is_unmounted():
    assert not any(
        path.endswith("/reminders/push") for path in main.app.openapi()["paths"]
    )


def test_register_replay_revisions_and_secret_free_response(app_client, subscription):
    slug, client = app_client
    op = new_id()
    first = register(client, slug, subscription, op=op)
    assert first.status_code == 200, first.text
    assert first.json()["push"]["effective"] is True
    for secret in subscription.values():
        assert secret not in first.text
        assert secret not in str(
            db.execute("SELECT response_json FROM reminder_processed_ops").fetchall()
        )
    assert register(client, slug, subscription, op=op).json() == first.json()
    assert register(client, slug, subscription).status_code == 409
    changed = {**subscription, "endpoint": ENDPOINT + "2"}
    assert (
        register(client, slug, changed, op=op).json()["error"]["code"] == "op_id_reused"
    )
    assert (
        db.execute("SELECT mutation_count FROM reminder_push_devices").fetchone()[0]
        == 1
    )


def test_auth_origin_validation_and_no_secret_echo(app_client, subscription):
    slug, client = app_client
    client.headers["Origin"] = "https://evil.example"
    assert register(client, slug, subscription).status_code == 403
    client.headers["Origin"] = "https://testserver"
    bad = {**subscription, "endpoint": "https://127.0.0.1/private"}
    response = register(client, slug, bad)
    assert response.status_code == 422
    assert bad["endpoint"] not in response.text
    client.cookies.clear()
    assert register(client, slug, subscription).status_code == 401


def test_ownership_rotation_tombstone_and_stale_provider_result(
    app_client, subscription
):
    slug, client = app_client
    assert register(client, slug, subscription).status_code == 200
    installation = db.execute("SELECT id FROM reminder_installations").fetchone()[0]
    room_id = db.execute("SELECT id FROM rooms WHERE slug = ?", (slug,)).fetchone()[0]
    with transaction(write=True):
        previous = store.for_dispatch_locked(installation, room_id)
    assert previous is not None
    assert ENDPOINT not in repr(previous)
    second = {**subscription, "endpoint": ENDPOINT + "2"}
    assert register(client, slug, second, 1, 1).status_code == 200
    with transaction(write=True):
        assert not store.invalidate_locked(
            installation, previous.subscription_id, previous.key_version
        )
        current = store.for_dispatch_locked(installation, room_id)
        assert current is not None
        assert store.invalidate_locked(
            installation, current.subscription_id, current.key_version
        )
        assert store.for_dispatch_locked(installation, room_id) is None
    assert (
        db.execute(
            "SELECT count(*) FROM reminder_push_subscriptions WHERE active = 1"
        ).fetchone()[0]
        == 0
    )
    assert (
        db.execute(
            "SELECT count(*) FROM reminder_push_subscriptions WHERE endpoint IS NOT NULL"
        ).fetchone()[0]
        == 0
    )
    other = TestClient(
        client.app,
        base_url="https://testserver",
        headers={"Origin": "https://testserver"},
    )
    assert (
        other.post(f"/api/v1/rooms/{slug}/session", json={"password": "pw"}).status_code
        == 200
    )
    assert (
        other.post(
            f"/api/v1/rooms/{slug}/reminders/enrollment",
            json={"op_id": new_id(), "timezone": "UTC"},
        ).status_code
        == 200
    )
    response = register(
        other,
        slug,
        {**subscription, "endpoint": "https://fcm.googleapis.com:443/fcm/send/fake"},
    )
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "subscription_unavailable"
    assert ENDPOINT not in response.text


def test_live_revocation_and_expiry_block_dispatch_and_registration(
    app_client, subscription, monkeypatch
):
    slug, client = app_client
    assert register(client, slug, subscription).status_code == 200
    installation = db.execute("SELECT id FROM reminder_installations").fetchone()[0]
    room_id = db.execute("SELECT id FROM rooms WHERE slug = ?", (slug,)).fetchone()[0]
    with transaction(write=True):
        db.execute(
            "UPDATE reminder_enrollments SET expires_at = ? WHERE installation_id = ?",
            (
                identity.stamp(identity.current_time() - timedelta(seconds=1)),
                installation,
            ),
        )
        assert store.for_dispatch_locked(installation, room_id) is None
    assert client.get(PUSH.format(slug)).json()["push"]["effective"] is False
    assert register(client, slug, subscription, 1, 1).status_code == 403
    with transaction(write=True):
        db.execute(
            "UPDATE reminder_enrollments SET expires_at = ? WHERE installation_id = ?",
            (identity.stamp(datetime.now(UTC) + timedelta(days=1)), installation),
        )
        db.execute(
            "UPDATE room_access_tokens SET revoked_at = CURRENT_TIMESTAMP WHERE room_id = ?",
            (room_id,),
        )
        assert store.for_dispatch_locked(installation, room_id) is None


def test_room_and_device_disable_are_distinct(
    app_client, subscription, home_password_hash
):
    slug, client = app_client
    second = "second-room"
    db.execute(
        "INSERT INTO rooms (name, slug, password_hash) VALUES (?, ?, ?)",
        ("Second", second, home_password_hash),
    )
    db.commit()
    assert (
        client.post(
            f"/api/v1/rooms/{second}/session", json={"password": "pw"}
        ).status_code
        == 200
    )
    assert (
        client.post(
            f"/api/v1/rooms/{second}/reminders/enrollment", json={"op_id": new_id()}
        ).status_code
        == 200
    )
    assert register(client, slug, subscription).status_code == 200
    assert register(client, second, subscription, 1, 0).status_code == 200
    installation = db.execute("SELECT id FROM reminder_installations").fetchone()[0]
    room_id = db.execute("SELECT id FROM rooms WHERE slug = ?", (slug,)).fetchone()[0]
    response = client.request(
        "DELETE", PUSH.format(slug), json={"op_id": new_id(), "base_room_revision": 1}
    )
    assert response.status_code == 200
    assert response.json()["push"]["subscribed"] is True
    assert client.get(PUSH.format(second)).json()["push"]["effective"] is True
    with transaction(write=True):
        assert store.for_dispatch_locked(installation, room_id) is None
    response = client.request(
        "DELETE",
        PUSH.format(slug) + "/device",
        json={"op_id": new_id(), "base_device_revision": 2},
    )
    assert response.status_code == 200
    assert response.json()["push"]["subscribed"] is False
    assert client.get(PUSH.format(second)).json()["push"]["room_enabled"] is False


def test_rate_limit_rollback_and_replay(app_client, subscription):
    slug, client = app_client
    op = new_id()
    assert register(client, slug, subscription, op=op).status_code == 200
    for revision in range(1, store.MAX_MUTATIONS_PER_HOUR):
        assert (
            register(client, slug, subscription, revision, revision).status_code == 200
        )
    limited = register(client, slug, subscription, 20, 20)
    assert limited.status_code == 429
    assert register(client, slug, subscription, op=op).status_code == 200
    assert db.execute(
        "SELECT mutation_count, revision FROM reminder_push_devices"
    ).fetchone() == (20, 20)
    with transaction(write=True):
        db.execute(
            "UPDATE reminder_push_devices SET window_started_at = '2000-01-01T00:00:00Z'"
        )
    assert register(client, slug, subscription, 20, 20).status_code == 200


def test_invalid_keys_and_conflicts_do_not_mutate(app_client, subscription):
    slug, client = app_client
    bad = {**subscription, "p256dh": "x" * 87}
    response = register(client, slug, bad)
    assert response.status_code == 422
    assert bad["p256dh"] not in response.text
    assert db.execute("SELECT count(*) FROM reminder_push_devices").fetchone()[0] == 0
    assert register(client, slug, subscription).status_code == 200
    stale = client.request(
        "DELETE", PUSH.format(slug), json={"op_id": new_id(), "base_room_revision": 0}
    )
    assert stale.status_code == 409
    assert client.get(PUSH.format(slug)).json()["push"]["effective"] is True


def test_device_cookie_alone_and_share_no_authority(app_client, subscription):
    slug, client = app_client
    cookie = client.cookies.get("__Host-listapp-device")
    isolated = TestClient(
        client.app,
        base_url="https://testserver",
        headers={"Origin": "https://testserver"},
    )
    isolated.cookies.set("__Host-listapp-device", cookie)
    assert isolated.get(PUSH.format(slug)).status_code == 401
    assert register(isolated, slug, subscription).status_code == 401
    assert (
        db.execute("SELECT count(*) FROM reminder_push_subscriptions").fetchone()[0]
        == 0
    )


def second_enrolled_room(client, home_password_hash):
    slug = "second-room"
    db.execute(
        "INSERT INTO rooms (name, slug, password_hash) VALUES (?, ?, ?)",
        ("Second", slug, home_password_hash),
    )
    db.commit()
    assert (
        client.post(
            f"/api/v1/rooms/{slug}/session", json={"password": "pw"}
        ).status_code
        == 200
    )
    assert (
        client.post(
            f"/api/v1/rooms/{slug}/reminders/enrollment", json={"op_id": new_id()}
        ).status_code
        == 200
    )
    return slug


def test_saturated_optouts_replay_and_reenable_stays_limited(
    app_client, subscription, home_password_hash
):
    slug, client = app_client
    second = second_enrolled_room(client, home_password_hash)
    assert register(client, slug, subscription).status_code == 200
    assert register(client, second, subscription, 1, 0).status_code == 200
    for revision in range(2, store.MAX_MUTATIONS_PER_HOUR):
        assert (
            register(client, slug, subscription, revision, revision - 1).status_code
            == 200
        )
    op = new_id()
    body = {"op_id": op, "base_room_revision": 19}
    first = client.request("DELETE", PUSH.format(slug), json=body)
    assert first.status_code == 200
    assert not first.json()["push"]["room_enabled"]
    assert client.get(PUSH.format(second)).json()["push"]["effective"]
    assert client.request("DELETE", PUSH.format(slug), json=body).json() == first.json()
    assert (
        client.request(
            "DELETE",
            PUSH.format(slug),
            json={"op_id": new_id(), "base_room_revision": 19},
        ).status_code
        == 409
    )
    assert register(client, slug, subscription, 20, 20).status_code == 429
    stop_body = {"op_id": new_id(), "base_device_revision": 20}
    stopped = client.request("DELETE", PUSH.format(slug) + "/device", json=stop_body)
    assert stopped.status_code == 200
    assert not stopped.json()["push"]["subscribed"]
    assert not client.get(PUSH.format(second)).json()["push"]["room_enabled"]
    assert (
        client.request("DELETE", PUSH.format(slug) + "/device", json=stop_body).json()
        == stopped.json()
    )
    assert (
        client.request(
            "DELETE",
            PUSH.format(slug) + "/device",
            json={"op_id": new_id(), "base_device_revision": 20},
        ).status_code
        == 409
    )
    assert register(client, second, subscription, 21, 2).status_code == 429
    assert db.execute(
        "SELECT active, endpoint, p256dh, auth FROM reminder_push_subscriptions"
    ).fetchone() == (0, None, None, None)
    assert (
        db.execute("SELECT mutation_count FROM reminder_push_devices").fetchone()[0]
        == 20
    )


def test_stop_before_any_registration_still_advances_revision(app_client):
    slug, client = app_client
    body = {"op_id": new_id(), "base_device_revision": 0}
    first = client.request("DELETE", PUSH.format(slug) + "/device", json=body)
    assert first.status_code == 200
    assert first.json()["push"]["device_revision"] == 1
    assert (
        client.request("DELETE", PUSH.format(slug) + "/device", json=body).json()
        == first.json()
    )
    assert (
        client.request(
            "DELETE",
            PUSH.format(slug) + "/device",
            json={"op_id": new_id(), "base_device_revision": 0},
        ).status_code
        == 409
    )


def test_share_link_only_does_not_authorize_push(app_client, subscription):
    slug, client = app_client
    room_id = db.execute("SELECT id FROM rooms WHERE slug = ?", (slug,)).fetchone()[0]
    list_id, _ = create_list("Shared", room_id)
    token = db.execute(
        "SELECT share_token FROM lists WHERE id = ?", (list_id,)
    ).fetchone()[0]
    public = TestClient(
        client.app,
        base_url="https://testserver",
        headers={"Origin": "https://testserver"},
    )
    assert public.get(f"/api/v1/share/{token}/changes?since=0").status_code == 200
    assert public.get(PUSH.format(slug)).status_code == 401
    assert register(public, slug, subscription).status_code == 401
    assert (
        public.request(
            "DELETE",
            PUSH.format(slug) + "/device",
            json={"op_id": new_id(), "base_device_revision": 0},
        ).status_code
        == 401
    )


def test_registration_replay_after_grant_revoked_is_denied(app_client, subscription):
    slug, client = app_client
    op = new_id()
    assert register(client, slug, subscription, op=op).status_code == 200
    with transaction(write=True):
        db.execute("UPDATE reminder_enrollments SET status = 'revoked'")
    response = register(client, slug, subscription, op=op)
    assert response.status_code == 403
    assert response.json()["error"]["code"] == "needs_resume"
    assert not client.get(PUSH.format(slug)).json()["push"]["effective"]


def test_registration_operation_id_cannot_cross_rooms(
    app_client, subscription, home_password_hash
):
    slug, client = app_client
    second = second_enrolled_room(client, home_password_hash)
    op = new_id()
    assert register(client, slug, subscription, op=op).status_code == 200
    response = register(client, second, subscription, op=op)
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "op_id_reused"
    assert not client.get(PUSH.format(second)).json()["push"]["room_enabled"]


def test_ownership_conflict_rolls_back_rate_and_op_record(app_client, subscription):
    slug, owner = app_client
    assert register(owner, slug, subscription).status_code == 200
    other = TestClient(
        owner.app,
        base_url="https://testserver",
        headers={"Origin": "https://testserver"},
    )
    assert (
        other.post(f"/api/v1/rooms/{slug}/session", json={"password": "pw"}).status_code
        == 200
    )
    assert (
        other.post(
            f"/api/v1/rooms/{slug}/reminders/enrollment",
            json={"op_id": new_id(), "timezone": "UTC"},
        ).status_code
        == 200
    )
    op = new_id()
    assert register(other, slug, subscription, op=op).status_code == 409
    assert db.execute("SELECT count(*) FROM reminder_push_devices").fetchone()[0] == 1
    assert (
        db.execute(
            "SELECT count(*) FROM reminder_processed_ops WHERE op_id = ?", (op,)
        ).fetchone()[0]
        == 0
    )
    assert (
        register(
            other, slug, {**subscription, "endpoint": ENDPOINT + "-other"}, op=op
        ).status_code
        == 200
    )


def test_concurrent_competing_registrations_have_one_winner(app_client, subscription):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier

    slug, client = app_client
    barrier = Barrier(2)

    def attempt(suffix):
        browser = TestClient(
            client.app,
            base_url="https://testserver",
            headers={"Origin": "https://testserver"},
        )
        browser.cookies.update(client.cookies)
        barrier.wait(timeout=5)
        return register(
            browser, slug, {**subscription, "endpoint": ENDPOINT + suffix}
        ).status_code

    with ThreadPoolExecutor(max_workers=2) as executor:
        results = list(executor.map(attempt, ["-one", "-two"]))
    assert sorted(results) == [200, 409]
    assert (
        db.execute(
            "SELECT count(*) FROM reminder_push_subscriptions WHERE active = 1"
        ).fetchone()[0]
        == 1
    )
    assert db.execute(
        "SELECT revision, mutation_count FROM reminder_push_devices"
    ).fetchone() == (1, 1)


def test_repeated_disable_reenable_cannot_evade_registration_limit(
    app_client, subscription
):
    slug, client = app_client
    for n in range(store.MAX_MUTATIONS_PER_HOUR):
        assert register(client, slug, subscription, n, n * 2).status_code == 200
        response = client.request(
            "DELETE",
            PUSH.format(slug),
            json={"op_id": new_id(), "base_room_revision": n * 2 + 1},
        )
        assert response.status_code == 200
    assert register(client, slug, subscription, 20, 40).status_code == 429
    assert not client.get(PUSH.format(slug)).json()["push"]["effective"]
    assert (
        db.execute("SELECT mutation_count FROM reminder_push_devices").fetchone()[0]
        == 20
    )


def test_saturated_stops_bound_noops_and_preserve_replay(app_client, subscription):
    slug, client = app_client
    for revision in range(store.MAX_MUTATIONS_PER_HOUR):
        assert (
            register(client, slug, subscription, revision, revision).status_code == 200
        )
    room_body = {"op_id": new_id(), "base_room_revision": 20}
    room_stop = client.request("DELETE", PUSH.format(slug), json=room_body)
    assert room_stop.status_code == 200
    device_body = {"op_id": new_id(), "base_device_revision": 20}
    device_stop = client.request(
        "DELETE", PUSH.format(slug) + "/device", json=device_body
    )
    assert device_stop.status_code == 200
    before = db.execute("SELECT count(*) FROM reminder_processed_ops").fetchone()[0]
    for _ in range(40):
        room = client.request(
            "DELETE",
            PUSH.format(slug),
            json={"op_id": new_id(), "base_room_revision": 22},
        )
        device = client.request(
            "DELETE",
            PUSH.format(slug) + "/device",
            json={"op_id": new_id(), "base_device_revision": 21},
        )
        assert room.status_code == device.status_code == 429
    assert (
        db.execute("SELECT count(*) FROM reminder_processed_ops").fetchone()[0]
        == before
    )
    state = client.get(PUSH.format(slug)).json()["push"]
    assert (state["room_revision"], state["device_revision"]) == (22, 21)
    # Replays and reused-ID errors are decided before revision and rate checks.
    assert (
        client.request("DELETE", PUSH.format(slug), json=room_body).status_code == 200
    )
    assert (
        client.request(
            "DELETE", PUSH.format(slug) + "/device", json=device_body
        ).status_code
        == 200
    )
    assert (
        client.request(
            "DELETE", PUSH.format(slug), json={**room_body, "base_room_revision": 22}
        ).json()["error"]["code"]
        == "op_id_reused"
    )
    assert (
        client.request(
            "DELETE",
            PUSH.format(slug) + "/device",
            json={**device_body, "base_device_revision": 21},
        ).json()["error"]["code"]
        == "op_id_reused"
    )
    assert (
        client.request(
            "DELETE",
            PUSH.format(slug),
            json={"op_id": new_id(), "base_room_revision": 20},
        ).json()["error"]["code"]
        == "revision_conflict"
    )
    assert (
        client.request(
            "DELETE",
            PUSH.format(slug) + "/device",
            json={"op_id": new_id(), "base_device_revision": 20},
        ).json()["error"]["code"]
        == "revision_conflict"
    )
    assert register(client, slug, subscription, 21, 22).status_code == 429
    assert (
        db.execute("SELECT count(*) FROM reminder_processed_ops").fetchone()[0]
        == before
    )


def test_noop_stops_before_registration_are_bounded(app_client):
    slug, client = app_client
    for revision in range(store.MAX_MUTATIONS_PER_HOUR):
        result = client.request(
            "DELETE",
            PUSH.format(slug) + "/device",
            json={"op_id": new_id(), "base_device_revision": revision},
        )
        assert result.status_code == 200
    before = db.execute("SELECT count(*) FROM reminder_processed_ops").fetchone()[0]
    for _ in range(40):
        assert (
            client.request(
                "DELETE",
                PUSH.format(slug) + "/device",
                json={"op_id": new_id(), "base_device_revision": 20},
            ).status_code
            == 429
        )
    assert (
        db.execute("SELECT count(*) FROM reminder_processed_ops").fetchone()[0]
        == before
    )
    assert db.execute(
        "SELECT revision, mutation_count FROM reminder_push_devices"
    ).fetchone() == (20, 20)


def test_device_stop_with_enabled_channel_and_no_endpoint_bypasses_limit(
    app_client, subscription
):
    slug, client = app_client
    for revision in range(store.MAX_MUTATIONS_PER_HOUR):
        assert (
            register(client, slug, subscription, revision, revision).status_code == 200
        )
    with transaction(write=True):
        db.execute(
            "UPDATE reminder_push_subscriptions SET active = 0, endpoint = NULL, p256dh = NULL, auth = NULL"
        )
    response = client.request(
        "DELETE",
        PUSH.format(slug) + "/device",
        json={"op_id": new_id(), "base_device_revision": 20},
    )
    assert response.status_code == 200
    assert not response.json()["push"]["room_enabled"]
    assert (
        db.execute("SELECT mutation_count FROM reminder_push_devices").fetchone()[0]
        == 20
    )


def test_noop_room_stops_share_the_registration_budget(app_client, subscription):
    slug, client = app_client
    for revision in range(store.MAX_MUTATIONS_PER_HOUR):
        result = client.request(
            "DELETE",
            PUSH.format(slug),
            json={"op_id": new_id(), "base_room_revision": revision},
        )
        assert result.status_code == 200
    assert register(client, slug, subscription, 0, 20).status_code == 429
    before = db.execute("SELECT count(*) FROM reminder_processed_ops").fetchone()[0]
    assert (
        client.request(
            "DELETE",
            PUSH.format(slug),
            json={"op_id": new_id(), "base_room_revision": 20},
        ).status_code
        == 429
    )
    assert (
        db.execute("SELECT count(*) FROM reminder_processed_ops").fetchone()[0]
        == before
    )
    assert (
        db.execute("SELECT mutation_count FROM reminder_push_devices").fetchone()[0]
        == 20
    )

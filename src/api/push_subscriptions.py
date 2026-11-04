"""Private subscription contract, intentionally NOT mounted by the application.

This router requires this lane's local schema. Mounting/migration belongs to
reviewed predecessor integration. It never issues a cookie or activates a grant.
Device-wide controls use a separate path/body, not an implicit room update.
"""

import hashlib
from typing import Annotated, ClassVar

from fastapi import APIRouter, Depends, Request
from pydantic import Field, StrictInt, StrictStr

from api.access import room_access
from api.errors import ApiError
from api.ops import Uuid
from api.reminders import (
    installation_for_request,
    personal_request_hash,
    run_personal_once_locked,
)
from api.requests import JsonBody, StrictBody, check_write_request, parse_body
from reminders import identity
from reminders import push_subscriptions as subscriptions
from reminders.push_transport import PushSubscription, PushSubscriptionError

router = APIRouter(dependencies=[Depends(check_write_request)])
Revision = Annotated[StrictInt, Field(ge=0)]


class RoomMutation(StrictBody):
    op_id: Uuid
    base_room_revision: Revision
    action: ClassVar[str] = "push_disable_room"


class RegisterSubscription(RoomMutation):
    base_device_revision: Revision
    endpoint: Annotated[StrictStr, Field(min_length=1, max_length=2048)]
    p256dh: Annotated[StrictStr, Field(min_length=87, max_length=87)]
    auth: Annotated[StrictStr, Field(min_length=22, max_length=22)]
    action: ClassVar[str] = "push_register"


class DeviceMutation(StrictBody):
    op_id: Uuid
    base_device_revision: Revision
    action: ClassVar[str] = "push_disable_device"


def _require_installation(request: Request) -> int:
    installation_id = installation_for_request(request)
    if installation_id is None:
        raise ApiError(403, "not_enrolled")
    return installation_id


def _revision(current: int | bool | str, base: int) -> None:
    if current != base:
        raise ApiError(409, "revision_conflict")


@router.get("/rooms/{slug}/reminders/push")
def get_push(slug: str, request: Request) -> dict:
    """Read own safe metadata. No raw endpoint, hashes, keys or other-room IDs."""
    with room_access(request, slug) as room:
        installation_id = _require_installation(request)
        return {"push": subscriptions.view_locked(installation_id, room.room_id)}


@router.put("/rooms/{slug}/reminders/push")
def register_push(slug: str, request: Request, body: JsonBody) -> dict:
    data = parse_body(RegisterSubscription, body)
    with room_access(request, slug, write=True) as room:
        installation_id = _require_installation(request)
        # Check the computed grant before replay as well: old successes cannot
        # revive an expired or revoked enrollment. Storage status is not authority.
        if identity.saved_grant_state_locked(installation_id, room.room_id) != (
            identity.STATUS_ACTIVE
        ):
            raise ApiError(
                403, "needs_resume", "Resume reminders on this device first."
            )
        try:
            subscription = PushSubscription(data.endpoint, data.p256dh, data.auth)
        except PushSubscriptionError:
            raise ApiError(422, "invalid_request") from None

        def run() -> dict:
            view = subscriptions.view_locked(installation_id, room.room_id)
            _revision(view["device_revision"], data.base_device_revision)
            _revision(view["room_revision"], data.base_room_revision)
            _count_mutation(installation_id)
            try:
                subscriptions.register_locked(
                    installation_id, room.room_id, subscription
                )
            except subscriptions.SubscriptionOwnedError:
                raise ApiError(
                    409, "subscription_unavailable", "Subscription unavailable."
                ) from None
            return _result(installation_id, room.room_id)

        result, _ = run_personal_once_locked(
            identity.INSTALLATION_SCOPE,
            installation_id,
            None,
            data.op_id,
            hashlib.sha256(
                f"{room.room_id}:{personal_request_hash(data)}".encode()
            ).hexdigest(),
            run,
        )
        return {
            "result": result,
            "push": subscriptions.view_locked(installation_id, room.room_id),
        }


def _count_mutation(installation_id: int) -> None:
    try:
        subscriptions.count_mutation_locked(installation_id)
    except subscriptions.SubscriptionRateError:
        raise ApiError(
            429, "rate_limited", "Too many subscription changes. Try later."
        ) from None


def _result(installation_id: int, room_id: int) -> dict:
    view = subscriptions.view_locked(installation_id, room_id)
    return {name: view[name] for name in ("device_revision", "room_revision")}


@router.delete("/rooms/{slug}/reminders/push")
def disable_push_room(slug: str, request: Request, body: JsonBody) -> dict:
    data = parse_body(RoomMutation, body)
    with room_access(request, slug, write=True) as room:
        installation_id = _require_installation(request)
        if identity.enrollment_row_locked(installation_id, room.room_id) is None:
            raise ApiError(403, "not_enrolled")

        def run() -> dict:
            view = subscriptions.view_locked(installation_id, room.room_id)
            _revision(view["room_revision"], data.base_room_revision)
            if not view["room_enabled"]:
                _count_mutation(installation_id)
            subscriptions.disable_room_locked(installation_id, room.room_id)
            return _result(installation_id, room.room_id)

        result, _ = run_personal_once_locked(
            identity.ENROLLMENT_SCOPE,
            installation_id,
            room.room_id,
            data.op_id,
            personal_request_hash(data),
            run,
        )
        return {
            "result": result,
            "push": subscriptions.view_locked(installation_id, room.room_id),
        }


@router.delete("/rooms/{slug}/reminders/push/device")
def disable_push_device(slug: str, request: Request, body: JsonBody) -> dict:
    """Stop this installation, even if its saved room grant needs an explicit resume.

    The current room cookie still has to authorize this request. This operation
    neither reads nor reveals any other room's enrollment or channel choices.
    """
    data = parse_body(DeviceMutation, body)
    with room_access(request, slug, write=True) as room:
        installation_id = _require_installation(request)

        def run() -> dict:
            view = subscriptions.view_locked(installation_id, room.room_id)
            _revision(view["device_revision"], data.base_device_revision)
            if not subscriptions.device_stop_needed_locked(installation_id):
                _count_mutation(installation_id)
            subscriptions.disable_device_locked(installation_id)
            return {
                "device_revision": subscriptions.view_locked(
                    installation_id, room.room_id
                )["device_revision"]
            }

        result, _ = run_personal_once_locked(
            identity.INSTALLATION_SCOPE,
            installation_id,
            None,
            data.op_id,
            personal_request_hash(data),
            run,
        )
        return {
            "result": result,
            "push": subscriptions.view_locked(installation_id, room.room_id),
        }

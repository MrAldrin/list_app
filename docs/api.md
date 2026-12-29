# JSON API

The contract between the server and the browser app. This page has the rules that
every endpoint shares. The schemas in `frontend/src/lib/contracts/v1/routes.ts`
describe the exact shapes, and the frontend uses their types.

## Parts

| Area | Covers |
|---|---|
| [Rooms and sessions](api-rooms.md) | Room password, sign-in limit, cookies, changing or deleting a room |
| [Sharing and invitations](api-sharing.md) | Share links, creation invitations |
| [Admin](api-admin.md) | Admin sign-in, admin room tools |
| [Lists and items](api-lists-items.md) | Data shapes, write operations, conflicts, rejection codes |
| [Reading and live updates](api-sync.md) | Changes feed, live update stream |
| [Personal reminder settings](api-reminders.md) | This device's enrollment and device settings (not shared) |

## Basics

- Base path `/api/v1`. Requests and responses are JSON (`Content-Type:
  application/json`). Every response has `Cache-Control: no-store` and an
  `X-Api-Version` header (see [API version](#api-version)). The
  [picture endpoints](api-lists-items.md#pictures) are the exception: they carry JPEG.
- Lists and items are identified by `uid`, a UUID string. A `uid` is never
  reused. Integer IDs, password hashes and room tokens are never sent. Share
  tokens are sent only to room members, by the share-link endpoints.
- A room is identified by its `slug` (the same as in `/room/{slug}`).
- Every room request checks room access on the server, in the same transaction
  as the read or write.
- An unknown room and a room you cannot access give the same response.

## Auth model

Only the room password gives room access. Share links, admin sign-in and
creation invitations never do.

- **Room password:** gives a room cookie. Rules: [rooms and sessions](api-rooms.md).
- **Share link:** a token in the path opens one list. It is never a cookie:
  [share links](api-sharing.md#share-links).
- **Admin password:** gives an admin cookie for admin endpoints: [admin](api-admin.md).
- **Invitation link:** lets anyone create a room:
  [creation invitations](api-sharing.md#creation-invitations).

## Security headers

Every response, whether API or page, sends `X-Content-Type-Options: nosniff`,
`X-Frame-Options: DENY` and `Content-Security-Policy: frame-ancestors 'none'`.
These headers stop other sites from framing the app. There is no full
Content-Security-Policy yet, because the page has an inline theme script. The code
is in `frontend/src/lib/server/api.ts` and the Bun adapter patch.

## API version

Server and browser share `EXPECTED_API_VERSION` in
`frontend/src/lib/contracts/v1/version.ts`. The server sends it as
`X-Api-Version` on every API response.

- Bump the version in a change that would break a frontend still open in a
  browser: a changed meaning, a removed or renamed field, or a new rule for
  writes. Adding a field or an endpoint needs no bump.
- A page that sees another number blocks writes and shows a Reload banner (see
  [offline viewing](offline-viewing.md#after-a-deploy)). A missing or unreadable
  header counts as compatible.

## Errors

HTTP errors use one shape:

```json
{"error": {"code": "not_authenticated", "message": "Sign in to this room."}}
```

| Status | `code` | When |
|---|---|---|
| 400 | `invalid_request` | Body is not valid JSON |
| 405 | `invalid_request` | Known API path, wrong method (`Allow` header lists the right ones) |
| 413 | `invalid_request` | Body larger than 64 KB (a picture: 500,000 bytes) |
| 415 | `invalid_request` | Write without `Content-Type: application/json` (a picture: `image/jpeg`) |
| 422 | `invalid_request` | Body is not a JSON object, missing, unknown or wrong fields (types are strict: `"3"` is not a number), a number out of range, unknown op `type`, bad `since`, a client `uid` already used |
| 401 | `invalid_password` | `POST …/session`: wrong password **or** unknown room (identical); admin sign-in: wrong password |
| 401 | `admin_required` | Admin endpoint without admin sign-in |
| 401 | `not_authenticated` | No room cookie, revoked or expired token, or unknown room |
| 401 | `share_unavailable` | Share link: the token opens no list (never issued, reset, or the list was deleted; identical) |
| 403 | `forbidden_origin` | Write without a same-origin `Origin` header |
| 403 | `wrong_password` | Change password or delete room: wrong room password (you have access) |
| 404 | `not_found` | Unknown API path |
| 404 | `list_unavailable` | Share-link endpoints: the list is gone or in another room |
| 404 | `item_unavailable`, `picture_unavailable` | [Pictures](api-lists-items.md#pictures): the item or picture is gone, or outside the caller's room or shared list |
| 409 | `too_many_pictures`, `picture_storage_full` | The item has 4 pictures; all pictures together use the whole space |
| 404 | `room_unavailable` | Admin password reset or delete: no room has this slug |
| 404 | `invitation_unavailable` | Creation invitation: unknown, expired, revoked, deleted or at its 5-room limit (identical) |
| 409 | `op_id_reused` | Same `op_id` sent again with a different body |
| 409 | `revision_conflict` | Personal reminder settings changed in another tab; refresh and review ([reminders](api-reminders.md#idempotency-and-revisions)) |
| 403 | `not_enrolled` | Personal reminder settings: no valid device cookie for this room ([reminders](api-reminders.md)) |
| 500 | `internal_error` | Unexpected server error (a bug); no details are sent |
| 429 | `too_many_attempts` | Too many failed sign-ins; `Retry-After` gives the seconds (see [sign-in limit](api-rooms.md#sign-in-limit)) |
| 503 | `unavailable` | Database busy or failing; retry later. Saved access stays. |

## Writes: same-origin rule

Every `POST`, `PUT` and `DELETE` must:

- send `Origin` equal to the server's own origin (scheme and host), and
  `Sec-Fetch-Site` either absent or `same-origin`. CORS is never enabled.
- send a JSON body with `Content-Type: application/json` (`DELETE …/session`
  and `DELETE …/pictures/{uid}` have no body; a picture `PUT` sends JPEG).

`GET` requests change no data and need only the cookie. One exception is
housekeeping: listing invitations deletes old inactive ones. Another is that
reading a link picture saves a copy of it.
`DELETE /api/v1/rooms/{slug}` has a JSON body.

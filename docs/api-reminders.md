# API: Personal reminder settings

Part of the [JSON API](api.md). These settings belong to **one device** (a browser
or installed app), not to a person or room. They are never in room feeds, share
links or live updates. Reminders are not sent yet: these endpoints only store and
preview settings, and the app [hides them](due-date-reminders.md#personal-reminder-settings).

## Device and enrollment

- **Device:** a random secret that the server makes at the first enrollment. The
  database stores only its sha256 hash.
- **Device cookie:** `__Host-listapp-device` on HTTPS, `listapp-device` on plain
  HTTP. HTTP-only, `SameSite=Lax`, `Path=/`, one year.
- **Enrollment:** one device in one room.
- **Grant:** the permission behind an enrollment. It is active only while the room
  token that started it is valid, the room password has not changed and it has not
  expired. Every request still needs the room cookie.

### Expiry and renewal

- A device expires one year after its last enrollment.
- A grant expires one year after the last enrollment, or one year after its room
  token was made, whichever is first.
- Only `POST enrollment` renews them. Reads and other writes never do.
- An expired device counts as missing. An expired grant reports `needs_resume`.

### Revocation

Signing out of the room, or changing or resetting its password, ends the grant.
The settings are kept. Signing in again does not bring the grant back; only a new
enrollment does. Deleting a room removes its enrollments.

## Endpoints

All paths are under `/api/v1/rooms/{slug}/reminders`. Each needs the room cookie
(else 401 `not_authenticated`). Writes follow the
[same-origin rule](api.md#writes-same-origin-rule).

| Request | Device cookie | Effect |
|---|---|---|
| `POST enrollment` | made if missing | Create or resume this device's enrollment |
| `GET preferences` | optional | Read the enrollment |
| `PATCH preferences` | required | Change mode or summary time, or opt out |
| `GET preferences/device` | optional | Read device settings, or `null` |
| `PATCH preferences/device` | required | Change device settings |
| `GET` / `PUT policy` | required | Read or replace the room policy |
| `GET` / `PUT lists/{uid}/policy` | required | Read or replace a list policy |
| `GET` / `PUT items/{uid}/policy` | required | Read or replace an item policy |
| `POST preview` | required | Show when an item would remind |

Every write has an `op_id` (UUID) and a `base_revision`; see
[idempotency](#idempotency-and-revisions). Bodies are at most 64 KB. Unknown fields
give 422.

### Enrollment (`POST enrollment`)

| Field | Value |
|---|---|
| `op_id` | Required |
| `base_revision` | `null` for a new enrollment, else the current `revision` |
| `timezone` | IANA name. Required for a new device. Later, change it with `PATCH preferences/device`; another value here gives 422 |
| `mode` | `quiet`, `daily_summary` (default), `scheduled` or `custom` |
| `summary_time` | `HH:MM`, default `09:00` |

The answer sets the device cookie and gives
`{"enrollment": {state, mode, summary_time, revision, activated_at}}`.

### Enrollment settings (`GET`/`PATCH preferences`)

Both return the same `enrollment` object. `state` is one of:

| `state` | Meaning |
|---|---|
| `active` | The grant works |
| `needs_resume` | The grant ended. Enroll again |
| `opted_out` | This device opted out of the room |
| `not_enrolled` | No usable device or enrollment. `revision` is `null` |

`PATCH` accepts `mode`, `summary_time` and `opted_out` (only `true`). It never
starts a grant.

### Device settings (`GET`/`PATCH preferences/device`)

They apply to every room this device is enrolled in. `GET` returns
`{"device": {...}}`, or `{"device": null}` without a device.

| Field | Value | Default |
|---|---|---|
| `revision` | integer | `1` |
| `timezone` | IANA zone | set at first enrollment |
| `all_day_time` | `HH:MM` | `09:00` |
| `quiet_hours` | `{start, end}` `HH:MM`, or `null` (off) | `22:00`–`08:00` |
| `daily_cap` | 1–50 | `10` |
| `spacing_minutes` | 1–60 | `10` |
| `paused` | boolean | `false` |
| `content_privacy` | `generic`, `counts` or `names` | `generic` |
| `overdue_repeat_days` | 1–30, or `null` (off) | `null` |

`PATCH` changes only the fields it gets. Only `quiet_hours` and
`overdue_repeat_days` accept `null`. Quiet hours need two different times. An
unknown time zone gives 422.

### Private policies

A policy says when to remind. An item policy replaces the list's, which replaces
the room's. Pausing the device or opting out of the room always wins.

- `GET` returns `policy` (this level) and `effective` (the one in use).
- A missing device or enrollment gives 403. A list or item outside the room gives
  404. A grant that needs resuming still allows these requests.

`PUT` replaces the whole policy:

| Field | Value |
|---|---|
| `op_id`, `base_revision` | Required. `base_revision` is 0 for the first policy |
| `state` | `replace`, `off` or `inherit` (use the level above). A room accepts only `replace` |
| `preset` | Only with `replace`: `quiet`, `daily_summary`, `scheduled` (one day before, and when due) or `custom` |
| `rules`, `summary_enabled` | Only with `custom` |
| `summary_time` | Room policy only |

There are at most five rules, of two kinds:

```json
{"kind": "relative", "amount": 1, "unit": "days"}
{"kind": "fixed", "date": "2026-10-18", "time": "09:00", "timezone": "Europe/Oslo"}
```

- Units are `minutes`, `hours`, `days` and `weeks`.
- A new or changed fixed rule must be in the future. Send its `id` to keep an
  existing one, also after it has passed.
- Returned policies have `scope`, `state`, `preset`, `summary_enabled`, `rules`,
  `revision` and `activated_at`. Relative rules come back as `basis`, `amount` and
  `key`: convert them to the input form before you save. Fixed rules also have
  `instant` and `activation`: leave those out.

### When a rule starts to count

A relative rule reminds only at or after the latest of these start times: the
enrollment, the policy in use, any later reset below it, and the item's due date
being set. Items without a time also use the start of the device's all-day time.
Changing the device time zone restarts the zone and the all-day time. Changing the
all-day time restarts only that.

## Idempotency and revisions

- The same `op_id` with the same action and body returns the stored result and
  applies nothing again. It renews nothing and sets no cookie. Only `state` is
  refreshed.
- The same `op_id` with another action or body gives 409 `op_id_reused`.
- An old `base_revision` gives 409 `revision_conflict`. Read again and review.
- Saving without a change keeps `revision` and `activated_at`. The order of rules
  does not count as a change.
- These `op_id`s are stored apart from those of list and item writes.
- A forged or expired device cookie gives 403 `not_enrolled` on writes that need a
  device. `POST enrollment` makes a new device instead.

If the answer to a device's first enrollment is lost, the retry makes a second
device. The unused one is harmless.

## Item preview

`POST preview` saves nothing. The body is `{"item_uid": "<uuid>", "draft": null}`.
Leave out `draft` to preview the saved policy. A draft is an item policy with
`state` and, if needed, `preset`, `rules` and `summary_enabled`.

The answer has `source`, `state`, `preset`, `timezone`, `disabled_reasons`,
`provisional_fixed_ids` (used only in this preview) and up to five future
`entries`:

| Field | Meaning |
|---|---|
| `kind` | `rules` or `summary` |
| `instant` | When, in UTC |
| `keys` | The rules behind it. Fixed rules are `fixed:<id>` |
| `deferred_until` | The end of quiet hours in UTC, if they delay it, else `null` |
| `local_day` | The day of a summary, else `null` |

A preview does not promise a notification. It leaves out the daily cap, spacing,
other items and past reminders. With `timezone_unavailable` in `disabled_reasons`,
`deferred_until` says nothing about quiet hours.

Old numeric IDs are still accepted: in policy paths, and as `item_id` in a preview
instead of `item_uid`.

## Limits and privacy

A device can enroll in 20 rooms, and a room can have 50 devices. Someone with
access to the database can read these settings.

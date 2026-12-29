# Change tracking

The database numbers every change in a room. The
[changes feed](api-sync.md#reading-the-changes-feed) uses the numbers to send only
what is new.

SQLite triggers in `frontend/scripts/schema.sql` and the
[migrations](deployment.md#schema-migrations) do the counting, inside the
writer's transaction. They cover every way to write. A write that is rolled back
leaves no trace.

## What is stored

| Field | Meaning |
|---|---|
| `rooms.change_seq` | The room's counter. Every change adds 1. |
| `lists.uid`, `items.uid` | Public UUIDs, never reused. |
| `lists.changed_seq`, `items.changed_seq` | The room's counter at the row's last change. |
| `deletions` | One row per deleted list or item. Kept for 90 days. |
| `rooms.deletions_pruned_seq` | The highest number among removed `deletions` rows. A client behind it gets a full snapshot. |
| `share_seq_floors` | The same, per list, for share links. |
| `processed_ops` | Stored answers per `op_id`, for safe retries. Kept for 30 days. |

The server removes old rows when it starts and once a day.

Share links use a number per list, so a visitor cannot see that other lists
changed. It is the highest number among the list, its items, its deletions and
its floor. The floor stops it from dropping when old deletions are removed.

## What the triggers do

| Write | Effect |
|---|---|
| Add or change a list or item | Count up and stamp `changed_seq`. A new row without a `uid` gets one. |
| Delete a list or item | Count up and add a `deletions` row. |
| Rename a room | Count up. |
| Add or delete a picture | Count up and stamp the item. |

Deleting a list records each item first, then the list. Password, token and
room-creation writes do not count. Resetting a share link does, which is harmless.

## Rules for code

- Never set `changed_seq` yourself. The triggers skip such a write to avoid a loop.
- Do not turn on `PRAGMA recursive_triggers`.
- A client may choose the `uid` of a new row. It must be a new UUID.
- **Rebuilding `rooms`, `lists` or `items` drops these triggers.** A migration
  that does this must create them again, and keep the `uid` and `changed_seq`
  columns and the `uid` indexes.

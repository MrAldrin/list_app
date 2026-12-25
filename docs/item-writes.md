# Item writes

Several people can have the same list open. A page is "stale" when it shows older
data than the database. These rules stop a stale page from overwriting newer
changes.

## Core rules

- **Check identity inside the write.** Writes find lists and items by `uid`,
  which is never reused. A write to something that is gone changes nothing.
- **Send what the user did, not the result.** A button sends "add 1" or "turn
  tag X on". The server applies that to the current data.
- **One transaction per action.** An action saves completely or not at all.
- **Check late edits.** A rename, edit or check carries the `changed_seq` that the
  page saw. If someone else changed the same value since, the server refuses the
  write. See [conflicts](api-lists-items.md#conflicts).

The handlers are in `frontend/src/lib/server/`.

## Per action

[Operation types](api-lists-items.md#operation-types) gives the exact fields and
results. In short:

| Action | Behavior |
|---|---|
| Add | Adds a new item, unchecks a checked one, or refuses a duplicate. |
| Quantity +/− | Adds to the stored number. Never below 1. |
| Edit dialog | Saves name, description, quantity and date together. |
| Check, uncheck | Shows **Undo** for 4 s. Undo does nothing if someone already changed it back. |
| Delete, undo | Undo makes a new item with the old data. It refuses if the name was added again. |
| Remove a tag | Also removes its color and takes it off every item. |
| One tag per item | Switching to it keeps each item's first tag. |
| Rename a tag | Changes the list, the color and every item in one write. |

## Field rules

- Text is trimmed. Item names keep their case. Duplicates are compared with a
  Unicode 15.1 lowercase key, `name_key`, unique per list.
- Limits are in [rejection codes](api-lists-items.md#rejection-codes). The input
  fields use the same limits.
- Unchecking an item still works when the list is full.

Database triggers enforce the same rules as a safety net. Two of them call SQLite
functions that the server registers. Another program can read the database, but
it must register the same functions before it can add or rename items.

At startup, the server checks the name-key algorithm and Unicode version, and
refuses to run on a mismatch. See the
[field constraints background](background/field-constraints.md) and
[more detail on writes](background/item-writes.md).

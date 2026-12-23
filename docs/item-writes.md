# Item writes and stale pages

Several people can have the same list open. A page is "stale" when it shows an
older state than the database. These rules stop a stale page from overwriting
newer changes or writing half an update.

## Core rules

- **Check identity inside the write.** Room writes find lists and items by their
  public `uid`, which is never reused. Share links are checked in the same
  transaction as the change. A stale page gets an error, and nothing changes.
- **Send intent, not a whole value.** Buttons send "add 1" or "toggle tag X",
  not the full value the page last saw. The database applies the intent to the
  current data.
- **One transaction per user action.** Multi-field changes either all succeed
  or all roll back. Failed writes leave no open transaction.
- **Late edits are checked.** A rename, edit or tick carries the `changed_seq`
  the page saw. If someone else changed the same value since, the write is
  refused (`changed_meanwhile`). See [conflicts](api-lists-items.md#conflicts).

The [JSON API](api.md) runs the operation handlers in `frontend/src/lib/server/` inside one write transaction.

## Per action

| Action | Behavior |
|---|---|
| Quantity +/− | Adds the delta; never below 1; empty counts as 1. The edit dialog sets an absolute value. |
| Add | Add, restore a checked item, or reject a duplicate in one transaction. A unique index blocks duplicate names per list using each trimmed name's Python `lower()` key. Adding and restoring count (`add_count`, `added_at`). |
| Edit dialog | Name, description, quantity and date saved together. The date is optional and can be cleared. Renaming to a duplicate name changes nothing. A stale edit of a changed value changes nothing (`changed_meanwhile`). |
| Item tag button | Toggles one tag on the current stored tags. An `active` value sets the state instead and is safe to repeat. In a single-tag list, turning a tag on leaves it as the only tag. |
| List tags | Add/remove one tag. Removing a tag also drops its color and its item assignments. Undo adds the tag again, then sets it on the items again. |
| Tag settings | Mode, show on items, only item tags and colors are stored per list. Switching to one tag per item keeps each item's first tag in the same write. |
| Rename tag | One write renames the list tag, its color and the tag on every item. Same name changes nothing; a name in use is refused. |
| Rename list | Identity, room ownership and name uniqueness checked in the same transaction. A lost race returns the normal duplicate-name warning. A stale rename of a changed name changes nothing (`changed_meanwhile`). |
| Check / uncheck | A toast names the item ("Checked milk", "Unchecked milk") with Undo for 4 s, so a tap on the wrong item while the list moves is easy to spot. Undo sets the item back, unless it is gone or someone already changed it back. Unchecking counts as an add; checking does not ([JSON API](api-lists-items.md#operation-types)). |
| Delete + undo | Undo restores name, done state, tags, description, quantity, date and add count as a new item. If the name was re-added meanwhile, undo warns and changes nothing. |
| Delete list / room | All deletes roll back if any step fails. |
| Admin password reset | The API finds the room by slug in the write transaction. If the room was deleted or replaced, nothing changes and the UI says so. |

## Field rules

Text is trimmed first. Item names keep their case. The server derives a Unicode 15.1
lowercase key for duplicate checks. Text and count limits, with their error
codes, are in [rejection codes](api-lists-items.md#rejection-codes). The Svelte
inputs use the same text limits (`maxlength`).

Unchecking an item, or adding a tag the list already has, still works when the
list is full.

The database guards the same rules as a safety net. `BEFORE INSERT` and
`BEFORE UPDATE` triggers reject blank or untrimmed names, a missing duplicate
key, missing slugs, quantities below 1, `done` other than 0 or 1, a completion
time on an unchecked item, and tags that are not a JSON array. The item-name
guards use registered SQLite functions to require Python-trimmed names and a
matching Python `lower()` key. Other SQLite connections can read the database
and update other item fields. Connections that insert or rename items must
register the same functions.

The server checks the name-key algorithm and Unicode versions at startup.
It refuses unsupported versions instead of rebuilding keys. See the
[field constraints background](background/field-constraints.md).

## Item identity

Item IDs are never reused: the `items` table uses `AUTOINCREMENT` (migration 2).
A stale checkbox, quantity, tag, edit or delete action on a deleted item
matches no row and changes nothing.

Finer details and test scope are in
[background](background/item-writes.md).

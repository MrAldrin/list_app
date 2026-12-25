# Hiding checked items

Turn on **Hide checked-off items** under **Options** to hide checked items. The
setting belongs to the list, so everyone sees the same. Nothing is deleted.

| Choice | What it hides |
| --- | --- |
| **All** (default) | Every checked item. |
| **After X days** | Items checked more than X full 24-hour periods ago. Default 7. |
| **Keep last X** | All but the X most recently checked items on the whole list. Default 10. |

- X is a whole number from 1 to 100,000.
- With **All**, an item you check stays in place until 5 s after your last tap,
  so you can undo a mistake.
- A line under the list says how many items are hidden. Search and the tag
  filter do not change that number.
- Hidden items still show up in [suggestions](adding-items.md). Adding one
  unchecks it and shows it again.
- Turning the switch off keeps your numbers. Turning it on again selects **All**.

## How it works

The server stores the setting and the time each item was checked, in UTC. The
browser decides what to hide, so this works offline. Open pages update within
about a minute when an item becomes old enough.

- Unchecking an item clears its time. Checking it again starts a new period.
- Deleting an item and undoing that keeps its time.
- Items checked before this feature existed have no time. **After X days** keeps
  them visible. **Keep last X** ranks them after items with a known time.

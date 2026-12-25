# Sorting items

Choose **Sort** under a list's **Options**. Tap the direction button to reverse
the order. The choice is yours alone: it is saved per list in this browser, and
other people keep their own.

| Sort by | Order (default first) | Uses |
| --- | --- | --- |
| Name | A–Z (app default), Z–A | The name, ignoring case. |
| Date | Soonest first, Latest first | The item's date. Items without a date come last. |
| Added | Newest first, Oldest first | The last time the item was added. |
| Most added | Most first, Fewest first | How many times the item was added. |

## Rules for every choice

- Open items come first and checked items below, both in the chosen order.
- After you check or uncheck a row, it stays where it is until 1.5 s after your
  last tap. Then it slides to its place. When checked items are hidden,
  [the row stays longer](checked-item-visibility.md). A new sort or tag filter
  applies at once.
- A touch on a row that moved in the last 0.3 s does nothing, so it cannot hit a
  neighbour. A mouse and the keyboard act at once.
- Ties are ordered by name, A–Z.
- Re-adding or unchecking an item also counts as an add. See
  [operation types](api-lists-items.md#operation-types).

The choices are defined in `ITEM_SORTS` (`frontend/src/lib/data/order.ts`).
Clearing the browser's site data resets the saved choice.

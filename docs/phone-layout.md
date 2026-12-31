# Phone layout

How pages with a bottom bar behave, and why. The rules are the same on iPhone and
Android.

## The bottom bar

The main control sits at the bottom, in reach of the thumb: **Add or Search** on a
list, **Add New List** in a room. On a list, the due bell is on its left and
**Options** on its right.

- The bar has no background or line. Its controls float over the list, just above
  the home bar, or just above the keyboard while you type.
- While the phone keyboard is open, the bell and **Options** hide. On a laptop they
  stay.
- A touch outside the bar while typing only closes the keyboard.
- **Options** opens its panel below the bar and scrolls it into view.
- Up to two short messages (toasts) show above the bar, clear of suggestions and
  the keyboard. When space is short, only the newest ones show.

## Notes while you write

In **Edit Item**, the notes field uses the space that the keyboard leaves.

- While you write notes with the phone keyboard open, only the notes, **Cancel** and
  **Save** show. The notes fill the space above the keyboard.
- When the keyboard closes, everything shows again. A quick pull down on the notes
  closes it, when the notes are at their top.
- With the keyboard closed, the notes grow with their text, to at least 12 lines.
  **Save** stays in view while the form scrolls.

## The page scrolls inside a box

These pages scroll inside a screen-sized box, not as a whole document. While the
keyboard is open, the box covers only the part of the screen that you can see.

- When you tap the empty field or **+**, the app asks the browser to focus without
  scrolling. If iOS still moves the view, the box follows it.
- The cost: pull-to-refresh and Safari's shrinking toolbar do not work here.

## Larger text

Text, icons and buttons grow together when the browser uses a larger text size.

- Use `rem` (a size that follows the browser's text size) for text, icons and
  spaces. Use `--touch` for the size of anything to tap: 44 to 56 px.
- When a list row gets too narrow, its quantity, tags and delete button move to a
  second line. The date moves below the name.
- `browser-tests/text-size.spec.ts` opens every main screen at 16, 20 and 24 px and
  finds controls that overlap, get cut off or leave the screen. Set `TEXT_LOOK` to a
  folder to save the pictures.

## The top of the screen

iOS 26 blurs the top of the screen unless the page has a solid colour there. It
checks only until the first tap. Therefore:

- Every page keeps a solid strip in the page colour at the top.
- The list title bar has a solid background and stays at the top.
- The installed app starts below an opaque status bar.
- The connection message sits below the title bar.

Check changes with the [phone look](browser-testing.md#phone-look).

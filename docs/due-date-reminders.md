# Due dates

An item can have a date, and also a time. The bell shows what is due in the room
or list on screen. It needs no setup and works offline. Phone notifications are
not built yet ([plan](../plans/due-date-reminders.md)).

## What counts as due

Only unchecked items with a date count. Days are local calendar days.

| Group | When |
| --- | --- |
| Overdue | The day has passed or, for an item with a time, the time has passed |
| Today | Today |
| Tomorrow | Tomorrow |
| Next 7 days | Days 2–7 |
| Later | After day 7 |

An item's date shows **Overdue** in red, and **Today** or **Tomorrow** in amber.
Views update every minute and when you come back to the page.

## The bell

- The number counts items that are overdue, due today or due tomorrow. It is red
  when something is overdue. Opening the bell does not clear it.
- In a room, the bell shows every list. On a list, it starts with that list, and
  you can switch to the whole room. A share link shows only its own list.
- Tap an item to open its list at that item. This clears the tag filter and
  search text, and says so.
- **Saved data** means that the page cannot confirm the latest data.

Each list on the room page shows its own count, such as "2 due, 1 overdue".

## Choosing a date and time

In the item editor, **Date** opens the phone's own date picker. After you choose a
date, the button shows it, and **+ Time** appears. That opens the phone's own time
picker. The **×** removes the time first, and then the date.

The app always shows dates as `2027-01-02` and times on the 24-hour clock. The
pickers follow the phone's settings, so a phone with a 12-hour clock shows AM and
PM while you choose.

## Due times

An item with a time also has a time zone, such as `Europe/Oslo`. It shows
below the date. Tap it to change the zone. Clearing the date clears both.

The server turns the date, time and zone into one exact moment. Until it has
confirmed that, the dialog says **The time will be confirmed when saved** under
the time zone, and the item is grouped by its date only.

## Personal reminder settings

These settings are hidden until phone notifications are ready.
`PERSONAL_REMINDER_SETTINGS_ENABLED` in
`frontend/src/lib/reminders/personal-reminders.ts` controls them. Their
[API](api-reminders.md) and unit tests stay in place.

## Code

- Rules: `frontend/src/lib/list/due-reminders.ts`.
- Clock: `frontend/src/lib/list/due-clock.svelte.ts`.
- Bell: `frontend/src/lib/list/DueCenter.svelte`.
- Date and time buttons: `frontend/src/lib/list/DuePicker.svelte`.
- Opening an item: `frontend/src/lib/list/reveal.ts`.
- Browser tests: `frontend/browser-tests/due-center.spec.ts`.

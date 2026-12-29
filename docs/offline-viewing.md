# Offline use

Rooms, lists and share links that you opened online also open without a network.
You can edit them. Changes wait on the phone and are sent when the connection
returns.

## What works offline

- **Works:** add, check, edit, tag, delete and undo items; change tag and
  hide settings; rename or delete a list; rename the room.
- **Needs a connection:** add or delete a [picture](item-pictures.md), create a list, change the password, delete a room, show
  or reset a share link, sign in or out, admin and invitations. These controls
  say "Needs a connection".

A changed row has a dot until it is sent. A notice says that you are offline and
how many changes wait. On a list it floats, so the rows do not move.

## Waiting changes

- Changes are sent in order when the app opens, comes back to the screen or gets
  its connection back. Nothing is sent while the app is closed.
- Closing or reloading the app keeps them. If the browser cannot store them, a
  reload loses them.
- Changes older than 30 days are not sent automatically, because the server may
  no longer know if it already received them. Choose **Send all** or **Discard**.
- The server decides if a new item is a duplicate. Until then, the phone shows
  its own estimate.

## When two people edit

Changes merge when they can. Two +1 taps add up. Adding an item that someone
else added keeps one item.

A change is refused when someone else changed the same thing in another way,
when the item or list is gone, or when the name is taken.

## Not saved

"N changes were not saved" opens a list with the reason for each one.

- **Dismiss** removes it.
- **Save mine anyway** sends it again. It shows when someone else changed the
  same thing.

Refused changes stay on the phone until you choose. They are never sent again
automatically.

## Access gone

| What happened | What to do with waiting changes |
| --- | --- |
| The room password changed | Sign in again, then choose **Send** or **Discard**. |
| You signed out | The same: they are kept, but not sent automatically. |
| The share link was reset | **Discard all** is the only choice. |
| You delete the room | They are discarded. The app asks first. |

## After a deploy

- The new version downloads in the background. A page moves to it when it has no
  unsent changes or typed text.
- If the page is too old for the server, it stops sending and shows **Reload**.
  Waiting changes are sent after the reload. See [API version](api.md#api-version).

Rules and mechanics: [offline editing details](background/offline-editing-details.md).

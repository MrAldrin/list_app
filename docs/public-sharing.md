# Sharing one list by link

**Share List** in a list's ⋮ menu makes a link. Anyone with the link can view
and edit that list without the room password. The link does not open the room.

**Reset share link** in the same menu makes a new link and stops the old one for
everyone. Pages that are already open lose access at their next action or check.
Data that someone already saw or copied cannot be taken back.

- Only people with room access can reset a link. Admin sign-in is not enough.
- Changing the room password does **not** reset share links. Reset them
  separately.
- The share page does not name the room, unless that browser also has access to
  the room. Then it shows a back arrow and **Reset share link**.
- `/list/<slug>` addresses are for people in the room. They never open a list to
  the public.

**Share Room** in the room menu sends the room's address. The other person still
needs the room password.

## How it works

- Each list has a random 256-bit token in `lists.share_token`. Renaming the list
  or restarting the app keeps it.
- Each write checks the token in the same transaction. A reset therefore also
  blocks queued edits and undo.
- Tokens are stored as plain text, because the database already holds the list
  itself. Treat links, server logs and backups as private.
- Pages use a `same-origin` referrer policy, so other sites do not receive the
  link. `no-referrer` would also blank the `Origin` header that writes need.

Endpoints: [share links](api-sharing.md#share-links). Tests:
`frontend/src/lib/server/sharing.test.ts` and `share.spec.ts` in the
[browser tests](browser-testing.md).

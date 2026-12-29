# Architecture

ListR is a mobile-first shared list app for small groups. It favors simplicity and
learning over scale: about five people use it.

This page is the source of truth for the stack and the main decisions. If the code
differs, agree which one changes. Details are in the linked guides.

## Stack

| Part | Choice |
| --- | --- |
| Browser app | Svelte 5 with SvelteKit, as a single-page app. See the [frontend guide](frontend/README.md). |
| Server | Bun, strict TypeScript and Effect 3, inside SvelteKit. |
| API | JSON under `/api/v1`. See the [contract](docs/api.md). |
| Live updates | Server-Sent Events: a one-way stream from server to browser. |
| Database | SQLite: one file, used by one server process. [Pictures](docs/item-pictures.md) are files beside it. |
| Hosting | Railway, built from the root `Dockerfile`. See [deployment](docs/deployment.md). |

One Bun process serves the app and the API from one address. There is no second
server.

## Main ideas

- **Rooms** hold lists. Everyone with the room password can manage the room. There
  are no personal accounts.
- **Lists** belong to a room. A [share link](docs/public-sharing.md) opens one list
  for viewing and editing, without the room.
- **Items** belong to a list.
- **Invitations** let people [create new rooms](docs/room-invitations.md). They
  never open an existing one.
- **The administrator** can see the list of rooms, reset their passwords and delete
  them, but needs a room's password to open it.

## Where rules live

Rules that change data run on the server. Rules that only change the view, such as
hiding checked items, run in the browser, so they work offline.

| Folder | Contents |
| --- | --- |
| `frontend/src/hooks.server.ts`, `frontend/src/routes/` | Request handling |
| `frontend/src/lib/server/` | Access, transactions, writes and live updates |
| `frontend/src/lib/contracts/v1/` | API contract |
| `frontend/install/` | App manifest and icons |
| `specs/` | Intended behavior, in Allium. Read the spec before you change an area, and start new features with one. |

## Several phones at once

- Writes send what the user did, not a whole new value. The server refuses an edit
  that would overwrite a newer one. See [item writes](docs/item-writes.md).
- The live stream says only that something changed. The page then fetches what is
  new. See [change tracking](docs/change-tracking.md).
- Offline, the browser shows its saved copy and keeps edits in IndexedDB. It sends
  them in order later. See [offline use](docs/offline-viewing.md).

## Security

- **Access is checked on the server for every request**, in the same transaction as
  the read or write. What a page has saved never counts as access.
- **Room sign-in** gives a random token in a cookie that JavaScript cannot read. The
  database stores only a hash. A password change ends all sign-ins for the room.
- **Share tokens** are long and random. People in the room can reset them. The share
  page does not name the room to outsiders.
- **Admin sign-in** uses its own signed cookie and never opens a room. The app does
  not start without `APP_PASSWORD`. Changing it ends all admin sessions.
- **Reminder settings** belong to one device, which has its own secret cookie.
- **Failed sign-ins** are [limited](docs/api-rooms.md#sign-in-limit).
- **Links in notes** are fetched by the server only from public internet addresses.
  See [pictures](docs/item-pictures.md#how-it-works).
- **Writes** must come from the app's own address. Other sites are never allowed
  (no CORS).

See the API's [access rules](docs/api.md#auth-model) and
[password rule](docs/api-rooms.md#room-password-rule).

## Main design choices

- **Fast editing on a phone.** The main control sits at the bottom, in reach of the
  thumb. See [phone layout](docs/phone-layout.md).
- **Adding never makes copies.** Adding a checked item unchecks it. See
  [adding items](docs/adding-items.md).
- **Names stay as typed**, without outer spaces. List and item names are compared
  without regard to case.
- **Hiding is not deleting.** Hidden checked items are still found by search. See
  [hiding checked items](docs/checked-item-visibility.md).
- **`/` opens your last room.** Admin tools are at `/admin`.
- **One installed app**, not one per room. Installing never gives access. See
  [home-screen installation](docs/home-screen-installation.md).

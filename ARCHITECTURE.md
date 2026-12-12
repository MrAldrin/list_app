# Architecture: Shared Shopping List App

## Purpose

ListR is a mobile-first shared list app for small groups. People add items,
mark them done, and organize/filter lists. The MVP prioritizes simplicity and
learning, targeting up to four simultaneous users rather than large-scale use.

## Core architecture decisions

- **Frontend:** Svelte 5 with SvelteKit as a single-page app (SPA), built to
  static files in `frontend/build/`. The browser runs the UI. See the
  [frontend guide](frontend/README.md).
- **Backend:** Bun, strict TypeScript and Effect 3 inside SvelteKit, with a
  JSON API under `/api/v1` (contract in [docs/api.md](docs/api.md)). Live updates reach open pages through
  Server-Sent Events (a one-way stream from server to browser).
- **One process, one origin:** the Bun server serves the API and the browser
  app at `/`. There is no second server and no CORS.
- **Storage:** SQLite, with one application instance using one database.
  Schema changes use a small own migration runner, not Alembic, which would
  add SQLAlchemy.
- **Hosting:** Railway with persistent volume storage, built from the root
  `Dockerfile`. Deployment configuration, process limits, and recovery
  procedures belong in the [deployment guide](docs/deployment.md).
- **Offline:** saved data can be viewed and edited without a network. Edits are
  kept on the device (IndexedDB) and sent when the connection is back. See
  [offline use](docs/offline-viewing.md) and the
  [conflict rules](docs/background/offline-editing-details.md#conflict-rules).
  Discuss other stack changes before implementation.

## Backend rewrite

The owner approved a rewrite of the backend to TypeScript on 2026-11-23.
Production switched from Python to Bun on 2026-11-25. Python FastAPI stays in
the repository as the rollback until it is retired. The work is in the Beads
epic `lr-5g6`.

- **Stack:** Bun, strict TypeScript and Effect 3 inside SvelteKit, as one
  process. Effect Schema is the API contract that server and browser share. The
  server uses the same SQLite file and schema, so no data moves.
- **Python is a reference, not an oracle.** The browser must see the same
  `/api/v1` routes, JSON, status codes, rejection codes and cookies. The inside
  of the server is free to differ and follows Effect style.
- **Checks:** the existing browser suite judges the new server. Property tests
  cover the op rules. Allium specs in `specs/` describe the app's behaviour.
  They stay after the switch as the behaviour contract: agents read the spec
  before they change an area, and new features start with a spec. The
  evidence is in the
  [stack research](docs/background/stack-research-2026-11/README.md).

## Domain and security boundaries

- **Room:** A password-protected workspace containing lists. Shared room access
  grants management rights; there are no individual owner/member accounts.
- **List:** Belongs to a room. Its `/share/{token}` URL uses a high-entropy
  token and grants public view and edit access, but not room management.
  Authorized room members can reset the link to revoke it for everyone.
  `/list/{slug}` is room-authorized navigation, not public access. See
  [public sharing](docs/public-sharing.md). The share page reveals nothing
  about the room unless the browser also has room access.
- **Item:** A list entry, with completion state and optional details/tags for
  organization. Field-level schema details may evolve.
- **Admin:** `/admin` requires the global app password. `APP_PASSWORD` must be
  nonblank before the app opens the database. There is no password-free
  fallback. Admins can view the room overview, reset passwords, and delete
  rooms. Rooms are not private from the server administrator. Admin login or
  `?admin=true` alone does not grant entry to a room. Admin sign-in uses its own
  signed, HTTP-only cookie (`__Host-` on HTTPS). The cookie is stateless. A
  changed `APP_PASSWORD` ends all admin sessions. See
  [API: Admin](docs/api-admin.md#admin).
- **Room authorization:** Entry requires the room password or a valid token
  issued after checking it. Private reads and operations revalidate access;
  cached UI state is not authorization. Password changes revoke old tokens.
  Password rules: [API: Room password rule](docs/api-rooms.md#room-password-rule).
  Failed sign-ins are limited per room and for all rooms together, in memory
  (see [API: Sign-in limit](docs/api-rooms.md#sign-in-limit)).
  The token lives in an HTTP-only room cookie (`__Host-`, Secure on HTTPS);
  JavaScript never sees it and the password is never stored. Plain HTTP
  (local testing) uses a cookie without `Secure`.
- **Personal reminder settings:** Each device (installation) has a random,
  server-issued secret. The app stores only its hash in an HTTP-only device
  cookie. Room enrollments need both the room cookie and the device cookie.
  Explicit enrollment creates or resumes a grant; reads never do. Sign-out or a
  password change cuts saved grants. See
  [API: Personal reminder settings](docs/api-reminders.md).
- **Same-origin writes:** Every API write must come from a page of this exact
  origin and send JSON. CORS is never enabled. The live streams are plain
  same-origin GET requests with the same cookie checks.
- **Creation invitations:** Authenticated admins issue reusable, expiring,
  revocable invitations to create rooms. Invitations never grant access to
  existing rooms; expiry/revocation does not affect rooms already created.
  See [room invitations](docs/room-invitations.md).

Token storage, revocation and cookie details are in the
[remembered-access guide](docs/home-screen-installation.md).
An unauthorized room visitor sees a password prompt, including when navigating
back from a public list.

## Code boundaries

The Bun server code is in `frontend/src/lib/server/` and
`frontend/src/hooks.server.ts`. The Python files below serve only the
rollback image until Python is retired.

- `src/main.py`: Entry point; runs uvicorn.
- `src/server.py`: `create_app()` builds the FastAPI app (API, old install
  routes, static files, then the Svelte app last).
- `src/api/`: JSON API under `/api/v1`. `src/api/ops.py` holds the item and
  list write rules; `src/api/cookies.py` holds the cookie flags for the room
  and admin cookies. The contract is in [docs/api.md](docs/api.md).
- `src/svelte_frontend.py`: Serves the built Svelte app at `/`, with the old
  page addresses and `/app/...` redirects.
- `src/pwa_routes.py`: Home-screen install manifests and icons, plus the
  `/sw.js` kill switch (below). `src/install_manifest.py` builds the manifests.
- `src/database_setup.py`: SQLite schema and the list of migrations.
- `src/migrations.py`: versioned migration runner and pre-migration backup.
- `src/database_crud.py`: Database reads/writes and persisted authorization.
- `src/password_hashing.py`: The bcrypt hash for room passwords.
- `src/identifiers.py`: Slugs, UUID checks and token hashes.
- `src/room_cookies.py` and `src/admin_access.py`: Room cookie rules and the
  admin cookie.
- `src/room_invitations.py`: Invitation logic.
- `src/live_updates.py`: Wakes open API live streams when a room changed.

Rules that change data live in Python. Display rules, such as hiding
checked items, run in the browser so they work offline.

## Major UX decisions

- Prioritize quick list editing on mobile, with changes reflected for other
  connected users through the live stream.
- Thumb reach on phones: the main add control sits in a bar at the bottom of
  the screen: **Add or Search** on a list and **Add New List** in a room. Up to two
  toasts show above the bottom bar, clear of suggestions and the phone keyboard.
  When space is short, only the newest toasts that fit show.
- On a list, the bottom bar holds the due bell (left, rarely used), the
  Add or Search pill (centre) and Options (right). The pill keeps its round
  shape while you type. While the phone keyboard is open, the bell and Options
  hide; on a laptop they stay.
- The bottom bar has two looks. While no field in it has focus, its controls
  float over the list just above the home bar; their round ends clear the
  rounded screen corners. While typing, they sit on a full-width strip on the
  keyboard. A touch outside the bar while typing only closes the keyboard;
  it does not act on what was tapped. Toasts still take taps.
- Pages with a bottom bar scroll inside a screen box, not the whole document.
  While the phone keyboard is open, the box covers only the part of the screen
  that stays visible. When you tap the empty Add or Search field or press +,
  the app asks the browser to focus without scrolling. If iOS still moves the
  visible area, the box follows to keep the header and list in view.
  The bar drops its home-bar gap while the keyboard is open. Trade-off: the
  document does not scroll there, so browser pull-to-refresh and Safari's
  toolbar collapse do not happen on these pages.
  The list title bar stays at the top edge with a solid background, and the
  page itself does not bounce. The home-screen app starts below an opaque
  status bar (status bar style `default`), and the connection pill sits
  below the top bar: iOS 26 otherwise blurs the top of the screen. iOS
  checks the top edge only until the first tap and keeps what it found, so a
  solid strip in the page colour stays at the top on every page.
  Options opens its panel below the bar and scrolls it into view.
- The add field creates a new item, leaves an existing active item unchanged,
  or unchecks an existing completed item, with feedback to the user. Enter adds
  the typed text unless an arrow key highlights a suggestion; clicking or tapping
  a suggestion selects it. Tab continues normal page navigation without choosing
  a suggestion. See [adding items](docs/adding-items.md).
- Each list can hide checked-off items immediately, after a full-24-hour age, or
  except for the last N checked items. Hiding does not remove items from search or
  matching; see [checked-item visibility](docs/checked-item-visibility.md).
- Room and list names are shown exactly as typed, with only outer spaces
  removed. Duplicate list names are compared ignoring case. Item names keep the
  case entered, while duplicates remain case-insensitive.
- `/` is a public remembered-room router; admin tools remain separate at `/admin`.
- Home-screen installation requests the current room as its launch address,
  without credentials. ListR remains one installed app identity, not one per
  room. Switching rooms does not deliberately retarget the installed icon.
- Installation never grants access. Sign-in carries over only where the browser
  copies cookies into the installed app. See
  [home-screen installation](docs/home-screen-installation.md).
- Offline: a service worker caches the app shell and the browser stores the last
  server snapshot. Edits made offline are queued on the device and sent in order
  when online; the server checks them against the row version the page saw. See
  [offline use](docs/offline-viewing.md).
- Old phone installs still hold the earlier app's service worker. `/sw.js`
  answers with a script that removes that worker and its caches (a kill
  switch). It must never return 404 or the app page. See
  [home-screen installation](docs/home-screen-installation.md).

## Evolution and documentation

This document is the source of truth for high-level architecture. If code differs,
flag the difference. Agree whether to change the implementation or update the
decision. Keep current operational details in `docs/`, supporting evidence and
history in `docs/background/`, proposed work in `plans/`, and unfinished work in
the [backlog](plans/backlog.md). Follow the documentation lifecycle in
[AGENTS.md](AGENTS.md).

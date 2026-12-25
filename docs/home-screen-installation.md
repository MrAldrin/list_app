# Home-screen installation

Open the room and sign in. Then use the browser's own **Add to Home Screen**. The
icon opens that room. The room menu (⋮) has **How to add to home screen**, with
the steps for your phone.

- On iOS 17.2 and later, the sign-in usually follows the app, so you do not sign
  in twice.
- If you install from the password page, the icon asks for the password.
- If you install from any other page, the icon opens your last room.
- Deleting an icon can also delete its saved sign-in.

Browsers choose the button names, and they can change. Source for Android:
[Chrome's help page](https://support.google.com/chrome/answer/9658361?co=GENIE.Platform%3DAndroid).

## Several rooms

Tap the room name to see the rooms that this browser has opened. **+ Add room**
opens another one. The app stays signed in to the current room.

ListR is one installed app, not one app per room. Switching rooms does not change
which room an icon opens.

## Remembered access

- Signing in gives the browser a random token in a cookie that JavaScript cannot
  read. It lasts one year. The database stores only a hash of it.
- Changing or resetting a room password signs out every device.
- The admin password and share links never give room access.
- The remembered last room and the room list only help you find a room. They do
  not give access.

Cookie names and flags: [API: Room session](api-rooms.md#room-session).

## How it works

- `/room/{slug}` pages link `/room-manifest/{slug}.webmanifest`, which starts at
  that room. All other pages link `/manifest.webmanifest`, which starts at `/`.
- Every manifest has `id: "/"` and `scope: "/"`, so there is one app identity.
- A manifest contains the public room slug only. It never contains a password,
  token, room name or invitation link.
- The server never says if a room exists. The icon of a deleted room shows the
  password page, and signing in says "Wrong room or password."
- `frontend/src/lib/server/install.ts` makes the manifests from
  `frontend/install/manifest.json`. Icons are under `/static/icons/`.
- `/sw.js` only removes the worker of the earlier app. It must never return 404
  or the app page. The current worker is `/service-worker.js`.
- `/app/...` addresses redirect to the same address at `/`.

Hosting needs: [HTTPS and proxy](deployment.md#https-and-proxy). Reasoning and
past results: [background](background/home-screen-installation.md).

## Real-device acceptance checklist

Use this only when the [risk level](scope.md#risk-level) calls for a device check.
Pick the steps that the change affects. Use HTTPS and test rooms. Do not remove a
working icon just to test.

1. **Fresh iPhone install:** sign in to room A in Safari, then Add to Home
   Screen. The icon opens room A without a second sign-in. Repeat with browser
   storage disabled.
2. **Install from the password page:** the icon opens room A and asks for the
   password.
3. **Restart:** reopen the app and restart the server. Access still works. Change
   the password elsewhere. The app asks for it and shows no private data.
4. **Old icon:** install on the old version, then upgrade. Test with valid,
   missing and revoked access.
5. **Several rooms:** open A and B in tabs and install from A. Switch to B, close
   and reopen. Then try to install from B.
6. **Other pages:** the start, share, admin and invitation pages use the default
   manifest only.
7. **Deleted room:** its icon shows the password page. Signing in fails.
8. **Android Chrome:** repeat steps 1 and 3 to 5. Try both "Install" and "Add
   shortcut" if offered.

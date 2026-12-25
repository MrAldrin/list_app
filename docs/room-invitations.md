# Self-service room creation

1. Sign in at `/admin`.
2. Under **Room invitations**, select **Generate 7-day invitation**.
3. Copy and save the displayed link; the full link is shown only once.
4. Share it with your group. Each person chooses a room name and password. The
   new room then opens, already signed in. They should keep the room URL and
   password.
5. Use **Revoke** beside an active invitation to stop further room creation immediately.

An invitation is reusable until seven days after generation and can create up to
5 rooms. After the fifth room, the link stops working like an expired one.
Creation and expiry times are displayed in UTC. If you lose the link, revoke it
and generate another. Existing rooms work normally after expiry or revocation.
Admin sees newly created rooms in the usual overview; reload if another person
has just created one.

Anyone who receives or is forwarded an invitation can create a room. The
invitation does not grant access to existing rooms. Room passwords grant
management rights to everyone who holds them; individual list URLs remain
public-by-link. Admin login alone does not grant room access: admins must also
use the room password or a valid room-access token. Admins can still view the
room overview and reset room passwords, so rooms are not private from the server
administrator.

## Invitation history

Revoked and expired invitations remain visible for seven days after they first
become inactive (revocation or expiry, whichever happens first). Opening or
refreshing the admin invitation list automatically deletes older invitation
records. There is no background scheduler, so records may stay in the database
longer if nobody opens the admin page. Deleted invitation links remain invalid.
Existing rooms and their access tokens are unaffected.

## Implementation boundaries

`frontend/src/lib/server/room-invitations.ts` stores invitation token hashes and lifecycle
timestamps in the separate `room_invitations` table. Public creation at
`/create-room/{token}` rechecks expiry and revocation inside the room-creation
transaction. An earlier valid page load is not enough to authorize creation. The
admin [invitation endpoints](api-sharing.md#creation-invitations) check admin
access on every call. After creation, the page signs in with the chosen
password through the normal room sign-in. If that fails, the room page asks for
the password. The password field shows its text, so there is no confirm field.
Invitations do not introduce individual accounts. No rate
limiting or CAPTCHA is implemented for this feature.

There is no abuse throttling, by agreement. Production should use HTTPS.
Invitation pages send `Cache-Control: no-store` and `Referrer-Policy:
same-origin`. Links still appear in browser history and may appear in hosting
access logs. Treat those logs as private.

Future personal accounts can replace room-password authorization independently of creation invitations.

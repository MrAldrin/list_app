# Room invitations

An invitation link lets people make their own room.

1. Sign in at `/admin`.
2. Under **Room invitations**, select **Generate 7-day invitation**.
3. Copy the link. The full link is shown only once.
4. Send it to your group. Each person chooses a room name and password, and the
   new room opens. They should keep its address and password.

A link works for seven days and for up to five rooms. **Revoke** stops it at
once. If you lose the link, revoke it and make another. Rooms that already exist
keep working.

## Who gets access

- Anyone who has the link can create a room. It never opens an existing room.
- Everyone with a room's password can manage that room.
- Admins cannot open a room without its password. They can see the list of
  rooms, reset a room password and delete a room, so rooms are not private from
  the administrator.

## How it works

- `frontend/src/lib/server/room-invitations.ts` stores a hash of each link and
  its times, shown in UTC.
- Creating a room checks the link again inside the write transaction.
- Old invitations stay in the list for seven days after they expire or are
  revoked. Opening the list deletes older ones.
- There is no limit on how often someone can try, by agreement.
- Links can appear in browser history and server logs. Treat those as private.

Endpoints: [creation invitations](api-sharing.md#creation-invitations).

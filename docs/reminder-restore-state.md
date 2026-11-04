# External reminder restore state

`src/reminders/restore_state.py` provides a persistence helper, not a sending
switch wired into the running app. It does not restore SQLite, change database
rows or start a scheduler. Existing [restore steps](deployment.md#restoration-and-rollback)
remain the operational guide.

## State and transitions

Callers pass an explicit `pathlib.Path` in a trusted persistent directory outside
SQLite backup/replacement paths. There is no default path or production
configuration. Keep this file and its sibling `<filename>.lock` outside database
restores; do not replace, delete or restore the lock while writers are running.

- `read_restore_state(path)` returns an immutable `RestoreState`: version `1`,
  `paused: bool`, and `resume_cutoff: datetime | None` (aware UTC).
- `initialize_paused(path)` creates only missing state, paused with no cutoff.
  Any existing entry, including corrupt state or a symlink, is refused.
- `pause(path)` requires valid state and retains the last cutoff.
- `resume(path, cutoff)` requires an explicit aware zero-offset datetime and
  valid state. It sets `paused=False`. The cutoff cannot move backward;
  equality is allowed. An unpaused snapshot always has a cutoff.

No clock is sampled. `RestoreStateError` means the operation cannot safely
complete. A consumer must deny sending on a missing, corrupt or unreadable guard,
not initialize it automatically or reuse a cached permission to send.

## Persistence and concurrency

This helper uses POSIX file operations and advisory `flock` on the private
sibling lock. All helper writers, across processes and threads, serialize the
whole read/validate/write operation. Readers do not acquire the lock and see a
complete old or new snapshot. This is not a guarantee that a concurrent reader
has seen the latest pause; final send coordination belongs to the consumer.
External editors must not bypass the helper's locking protocol.

Updates write a same-directory temporary file with mode `0600`, flush and
`fsync` it, atomically publish it, then `fsync` the directory. Initialization
publishes with an exclusive hard link, never an overwriting rename. Updates
replace the state inode, never the lock inode. The directory must already exist,
be writable only by trusted operators, and support these local filesystem
operations. The helper does not create directories or choose their permissions.

Reads are bounded to 1 KiB. Only the three version-1 fields are accepted, with
no duplicate keys. UTC timestamps use exactly six fractional digits and `Z`.
Symlinks, non-regular files and group/other file permissions are rejected.

An error after atomic publication (for example, directory `fsync` failure) may
leave the new state visible with uncertain crash durability. An exception does
not promise rollback. Keep sending stopped, inspect the guard, and successfully
persist the intended pause/resume before relying on it. If temporary-file
cleanup fails, a private temporary file may remain; it is never read as state.

## Consumer boundary

The helper does not reconcile occurrences. The scheduler contract is to suppress
work only when its **actual eligible/wake instant is strictly before** the
resume cutoff. Equality and future snoozes remain eligible. Existing attempted
markers, deduplication records and quota charges must be retained. Integration
of these rules is separate from this persistence helper.

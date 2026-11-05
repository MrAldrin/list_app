# Reminder push payload contract

This contract describes the existing service worker's isolated push handling.
The current payload builder is TypeScript only; it is not connected to the
Python sender or phone enrollment. Before every encryption, a future Python
sender must implement equivalent validation using the configured canonical HTTPS
origin, never an incoming Host header. Cross-language parity tests must cover
origin, target, group ID, privacy and field bounds. Never put credentials, share
tokens, privileged actions or arbitrary URLs in a payload.

The JSON envelope is declarative Web Push (`web_push: 8030`). Its notification
has `title`, `body`, an absolute `navigate` URL, `tag`, and `data`. The data is
`{"version":1,"id":"<group>","privacy":"generic"}`; the stable group ID and
tag are the same 24-character base64url group ID, distinct from event IDs.
Navigation is restricted to `/` or `/room/<slug>` on the canonical origin,
without query or fragment. The sender must validate the single database slug
and percent-encode it as one path segment. A room still requires normal
authorization. Generic content is `ListR` and `You have reminders. Open ListR.`
It contains no event list, lease, installation ID or names. Counts or names
require explicit content opt-in and current server authorization at send; then
`privacy` is `private` and title/body are nonempty plain text, at most 80/240
characters. The worker does not fetch private content before showing a push.

The builder omits `mutable`: a declarative-capable browser displays the payload
without waking the worker. Older browsers deliver it to the worker, which shows
the notification. A declarative event with a proposed notification is left to
the browser, avoiding a second display. Empty, malformed and unrecognized
payloads received by the worker produce a generic root-link notification.
Clicks handled by the worker recheck the target and focus an exactly matching
window, or open the safe target. A click only navigates: it never reads,
dismisses, snoozes, completes or enrolls a reminder.

**Review boundary:** a browser can display and navigate a valid declarative
payload without running the worker, including when the worker was removed.
Worker validation cannot sanitize such a payload. Sender integration must apply
these builder rules before every send; review the canonical origin, opt-in,
bounds and navigation at that boundary. Automated worker tests do not prove
real closed-app delivery on phones.

Format and event semantics: [WebKit's Declarative Web Push guide](https://webkit.org/blog/16535/meet-declarative-web-push/)
and the [Push API declarative message specification](https://w3c.github.io/push-api/#the-declarative-push-message).

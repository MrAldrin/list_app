# Reminder push payload contract

This contract describes the existing service worker's isolated push handling.
Pure TypeScript and Python builders validate the payload; neither is connected
to the Python sender or phone enrollment. Before every encryption, a future
sender must apply this validation using the configured canonical HTTPS origin,
never an incoming Host header. Shared fixtures check cross-language parity.
Never put credentials, share tokens, privileged actions or arbitrary URLs in a
payload.

The configured origin must be lowercase HTTPS with at least two ASCII DNS
labels, no trailing dot, and an optional canonical decimal non-default port.
IP addresses, single-label hosts, Unicode and `xn--` labels are unsupported;
this common subset avoids different URL and IDNA normalization across languages.
Invalid origins are errors, not automatically corrected.

The JSON envelope is declarative Web Push (`web_push: 8030`). Its notification
has `title`, `body`, an absolute `navigate` URL, `tag`, and `data`. The data is
`{"version":1,"id":"<group>","privacy":"generic"}`; the stable group ID and
tag are the same 24-character base64url group ID, distinct from event IDs.
Navigation is restricted to `/` or `/room/<slug>` on the canonical origin,
without query or fragment. The sender must validate the single database slug
and percent-encode it as one path segment. A room still requires normal
authorization. Generic content is `ListR` and `You have reminders. Open ListR.`
It contains no event list, lease, installation ID or names. Counts or names
require content opt-in as the boolean `true` and current server authorization at
send. Absent or null private content gives generic content; malformed content or
a non-boolean opt-in is rejected. With private content, `privacy` is `private`
and title/body are nonempty plain text, at most 80/240
UTF-16 code units, matching JavaScript string length. The worker does not fetch
private content before showing a push.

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

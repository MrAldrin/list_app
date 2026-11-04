"""Synchronous Web Push sender for one message to one subscription.

The module encrypts a payload (RFC 8291 `aes128gcm`), signs VAPID headers
(RFC 8292) and sends one HTTPS POST to a provider push endpoint (RFC 8030). It
returns a typed `PushOutcome`. It has no retry loop, scheduler, quota or
database access. `PushConfig.app_origin` is validated for the caller; the
transport does not read it.

Caller contract: callers revalidate the saved room grant, room/list/item state,
quiet hours, pause, quota and spacing reservations immediately before dispatch,
outside any database lock. This module does not check those.

Delivery claims: ACCEPTED means the provider accepted the message. It does not
mean delivered, displayed or read. AMBIGUOUS means the request was written but
no final response arrived, so the provider may already have accepted it. A
repeated send with the same topic can only replace an older pending message at
the provider. Exactly-once delivery is not claimed.

Provider host policy: the endpoint host must match exactly one of these, before
any DNS lookup:
- `fcm.googleapis.com` (Chrome and other FCM-routed browsers)
- `updates.push.services.mozilla.com` (Firefox)
- `*.push.apple.com` (Safari and iOS; at least one label before the suffix)

Network policy: DNS is resolved once per send, on a bounded process-wide worker
pool. Every answer must be a public global IP address. One private, reserved or
unparseable answer rejects the endpoint. The socket connects only to validated
addresses from that answer. TLS uses the original host name for SNI and
certificate verification, and the HTTP Host header carries the same name. Redirects
are not followed. The environment's proxy settings and SSLKEYLOGFILE are not used.

Time policy: one send has a finite budget (`budget_seconds`). DNS, each connect
with its TLS handshake, the request write and the response head each take at
most the time left in that budget. The message TTL is the remaining relevance
time, measured as a UTC instant difference and reduced by monotonic time spent
since the send began. It is rechecked just before the write. The VAPID JWT has
its own fixed lifetime.

Imports: `py_vapid`, `http_ece` (through `pywebpush`) and `cryptography` are
used directly. Their versions are pinned by `uv.lock` through `pywebpush`.

Secret caveat: `PushConfig` and `PushSubscription` hold secrets in fields. Do not
serialize them with `dataclasses.asdict`, `astuple`, `vars` or pickle.
"""

import base64
import contextlib
import email.utils
import ipaddress
import math
import re
import socket
import ssl
import threading
import time
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from enum import StrEnum
from typing import NamedTuple, Protocol

from cryptography.hazmat.primitives.asymmetric import ec
from py_vapid import Vapid, VapidException
from pywebpush import WebPusher

MAX_ENDPOINT_LENGTH = 2048
MAX_PAYLOAD_BYTES = 3000  # Plaintext budget under the 4096-byte record limit.
MAX_TTL_SECONDS = 86_400  # Largest push TTL; daily summaries expire by next day.
MAX_RETRY_AFTER_SECONDS = 86_400
MAX_CONNECT_ATTEMPTS = 4
MAX_TIMEOUT_SECONDS = 60.0

_HTTPS_PORT = 443
_VAPID_JWT_SECONDS = 60 * 60  # Fixed; independent of the message TTL.
_DNS_TIMEOUT_SECONDS = 5.0
_DNS_WORKERS = 4
# Process-wide: lookups that outlive their caller keep their slot until
# `getaddrinfo` returns, so a stuck resolver can hold at most this many slots.
_DNS_SLOTS = threading.BoundedSemaphore(_DNS_WORKERS)
_MAX_RESPONSE_HEAD_BYTES = 8192
_MAX_INTERIM_RESPONSES = 4
_P256DH_RAW_LENGTH = 65
_P256DH_ENCODED_LENGTH = 87  # Unpadded base64url of 65 bytes.
_AUTH_SECRET_LENGTH = 16
_AUTH_ENCODED_LENGTH = 22  # Unpadded base64url of 16 bytes.
_VAPID_KEY_LENGTH = 32
_VAPID_KEY_ENCODED_LENGTH = 43  # Unpadded base64url of 32 bytes.
_APPLE_PUSH_SUFFIX = ".push.apple.com"
_PROVIDER_HOSTS = frozenset({"fcm.googleapis.com", "updates.push.services.mozilla.com"})
_NAT64_PREFIX = ipaddress.ip_network("64:ff9b::/96")

_BASE64URL = re.compile(r"[A-Za-z0-9_-]+")
_MAILTO_CONTACT = re.compile(r"mailto:[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+")
_TOPIC = re.compile(r"[A-Za-z0-9_-]{1,32}")
# No query, fragment, userinfo or percent-encoding: provider paths are plain.
_ENDPOINT = re.compile(r"https://([a-z0-9.-]+)(:443)?(/[A-Za-z0-9._~!$&'()*+,;=:/-]*)")
_ORIGIN = re.compile(r"https://([a-z0-9.-]+)")
_HOST_LABEL = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")
_STATUS_LINE = re.compile(rb"HTTP/1\.[01] ([0-9]{3})(?:[ \t][\x20-\x7e\t]*)?")
_HEADER_LINE = re.compile(
    rb"([!#$%&'*+.^_`|~0-9A-Za-z-]+):[ \t]*([\x20-\x7e\t]*?)[ \t]*"
)

_ENDPOINT_REFUSED = "push endpoint is not an allowed provider HTTPS URL"
_KEYS_MALFORMED = "push subscription keys are malformed"

Clock = Callable[[], float]


class PushConfigError(ValueError):
    """Push configuration is missing or invalid. The message never echoes input."""


class PushSubscriptionError(ValueError):
    """A stored or submitted subscription is invalid. Never echoes its values."""


class PushInputError(ValueError):
    """A caller-supplied message, topic or time is invalid."""


class _BudgetExhausted(Exception):
    """The send budget or a read deadline ran out. Carries no values."""


class _ResolverUnavailable(Exception):
    """DNS capacity is busy or the lookup did not finish in its wait."""


class PushOutcomeKind(StrEnum):
    """Provider result. The caller chooses the follow-up; this module never retries.

    accepted: the provider accepted the request (not delivered or displayed).
    retry_later: nothing was written; or 408, 429 or 5xx. Honour retry_after_seconds.
    ambiguous: the request was written but no final response arrived.
    endpoint_gone: 404 or 410; the subscription is probably dead.
    endpoint_rejected: DNS, IP or certificate policy refused the endpoint; nothing sent.
    configuration_pause: 401 or 403; VAPID or provider configuration needs an operator.
    permanent_failure: any other final status, including 3xx (never followed).
    expired: the message's relevance ended before the write.
    """

    ACCEPTED = "accepted"
    RETRY_LATER = "retry_later"
    AMBIGUOUS = "ambiguous"
    ENDPOINT_GONE = "endpoint_gone"
    ENDPOINT_REJECTED = "endpoint_rejected"
    CONFIGURATION_PAUSE = "configuration_pause"
    PERMANENT_FAILURE = "permanent_failure"
    EXPIRED = "expired"


@dataclass(frozen=True, slots=True)
class PushOutcome:
    """Result of one send attempt. The caller decides what to do next."""

    kind: PushOutcomeKind
    http_status: int | None = None
    retry_after_seconds: int | None = None
    diagnostic: str = ""


class ByteStream(Protocol):
    def sendall(self, data: bytes, /) -> None: ...
    def recv(self, bufsize: int, /) -> bytes: ...
    def settimeout(self, value: float | None, /) -> None: ...
    def close(self) -> None: ...


AddressResolver = Callable[[str, float], Sequence[str]]
StreamOpener = Callable[[str, str, float], ByteStream]


@dataclass(frozen=True, slots=True, repr=False)
class PushConfig:
    """VAPID and canonical-origin settings, validated when constructed.

    `vapid_private_key` is the raw P-256 scalar as unpadded base64url. Keep it
    in deployment secrets only; it is never shown in repr or errors.
    """

    vapid_private_key: str
    vapid_contact: str  # A `mailto:` address, as VAPID requires.
    app_origin: str  # Canonical `https://host`, with no path, port or userinfo.

    def __post_init__(self) -> None:
        _decode_vapid_private_key(self.vapid_private_key)
        try:
            vapid = Vapid.from_raw(self.vapid_private_key.encode("ascii"))
        except ValueError:
            raise PushConfigError(
                "VAPID private key is not a valid P-256 key"
            ) from None
        if not isinstance(self.vapid_contact, str) or not (
            len(self.vapid_contact) <= 254
            and _MAILTO_CONTACT.fullmatch(self.vapid_contact)
        ):
            raise PushConfigError("VAPID contact must be a mailto: address")
        try:
            # The library enforces its own `sub` rules at signing time; check now.
            vapid.sign({"aud": "https://fcm.googleapis.com", "sub": self.vapid_contact})
        except VapidException:
            raise PushConfigError("VAPID contact is rejected by the signer") from None
        if not isinstance(self.app_origin, str) or not _is_canonical_origin(
            self.app_origin
        ):
            raise PushConfigError("app origin must be a canonical https origin")

    def __repr__(self) -> str:
        return (
            "PushConfig(vapid_private_key=<redacted>, "
            f"vapid_contact={self.vapid_contact!r}, app_origin={self.app_origin!r})"
        )


@dataclass(frozen=True, slots=True, repr=False)
class PushSubscription:
    """One browser subscription. Validated when constructed; never repr'd."""

    endpoint: str
    p256dh: str
    auth: str

    def __post_init__(self) -> None:
        _parse_endpoint(self.endpoint)
        _decode_p256dh(self.p256dh)
        _decode_auth(self.auth)

    def __repr__(self) -> str:
        return "PushSubscription(endpoint=<redacted>, keys=<redacted>)"


class _ParsedEndpoint(NamedTuple):
    host: str
    path: str


class _ResponseError(Exception):
    """A response head could not be read or parsed. Carries no response text."""


def _encode_unpadded(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _canonical_base64url(
    value: object, encoded_length: int, raw_length: int
) -> bytes | None:
    """Decode canonical unpadded base64url, or None. Length is checked before decoding."""
    if not isinstance(value, str) or len(value) != encoded_length:
        return None
    if not _BASE64URL.fullmatch(value):
        return None
    raw = base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))
    if len(raw) != raw_length or _encode_unpadded(raw) != value:
        return None
    return raw


def _decode_vapid_private_key(value: object) -> bytes:
    raw = _canonical_base64url(value, _VAPID_KEY_ENCODED_LENGTH, _VAPID_KEY_LENGTH)
    if raw is None:
        raise PushConfigError("VAPID private key is malformed")
    try:
        # Rejects zero and scalars at or above the curve order.
        ec.derive_private_key(int.from_bytes(raw, "big"), ec.SECP256R1())
    except ValueError:
        raise PushConfigError("VAPID private key is not a valid P-256 key") from None
    return raw


def _decode_p256dh(value: object) -> bytes:
    raw = _canonical_base64url(value, _P256DH_ENCODED_LENGTH, _P256DH_RAW_LENGTH)
    if raw is None or raw[0] != 0x04:
        raise PushSubscriptionError(_KEYS_MALFORMED)
    try:
        ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), raw)
    except ValueError:
        raise PushSubscriptionError(_KEYS_MALFORMED) from None
    return raw


def _decode_auth(value: object) -> bytes:
    raw = _canonical_base64url(value, _AUTH_ENCODED_LENGTH, _AUTH_SECRET_LENGTH)
    if raw is None:
        raise PushSubscriptionError(_KEYS_MALFORMED)
    return raw


def _is_valid_dns_host(host: str) -> bool:
    """Lowercase ASCII DNS name with at least two labels and no IP literal."""
    if len(host) > 253:
        return False
    labels = host.split(".")
    if len(labels) < 2 or not all(_HOST_LABEL.fullmatch(label) for label in labels):
        return False
    # A numeric last label rejects dotted IPv4 and shorthand forms like 127.1.
    return not labels[-1].isdigit()


def _is_provider_host(host: str) -> bool:
    if host in _PROVIDER_HOSTS:
        return True
    return host.endswith(_APPLE_PUSH_SUFFIX) and len(host) > len(_APPLE_PUSH_SUFFIX)


def _is_canonical_origin(origin: str) -> bool:
    if len(origin) > 253 + len("https://"):
        return False
    match = _ORIGIN.fullmatch(origin)
    return match is not None and _is_valid_dns_host(match.group(1))


def _parse_endpoint(endpoint: object) -> _ParsedEndpoint:
    if (
        not isinstance(endpoint, str)
        or len(endpoint) > MAX_ENDPOINT_LENGTH
        or not endpoint.isascii()
    ):
        raise PushSubscriptionError(_ENDPOINT_REFUSED)
    match = _ENDPOINT.fullmatch(endpoint)
    if match is None:
        raise PushSubscriptionError(_ENDPOINT_REFUSED)
    host, path = match.group(1), match.group(3)
    if not _is_valid_dns_host(host) or not _is_provider_host(host):
        raise PushSubscriptionError(_ENDPOINT_REFUSED)
    # Dot-segments and empty segments are ambiguous, so they are refused.
    if "/." in path or "//" in path:
        raise PushSubscriptionError(_ENDPOINT_REFUSED)
    return _ParsedEndpoint(host=host, path=path)


def _is_public_address(text: str) -> bool:
    """True only for a global unicast IP that is not a translated or tunnelled form."""
    try:
        address = ipaddress.ip_address(text)
    except ValueError:
        return False
    if isinstance(address, ipaddress.IPv6Address) and (
        address.ipv4_mapped is not None
        or address.sixtofour is not None
        or address.teredo is not None
        or address in _NAT64_PREFIX
    ):
        return False
    return address.is_global and not address.is_multicast and not address.is_private


def _encode_payload(payload: str) -> bytes:
    try:
        data = payload.encode("utf-8")
    except UnicodeEncodeError:
        # The chained error would quote part of the payload; suppress it.
        raise PushInputError("payload must be valid UTF-8 text") from None
    if not data:
        raise PushInputError("payload must not be empty")
    if len(data) > MAX_PAYLOAD_BYTES:
        raise PushInputError(f"payload must be at most {MAX_PAYLOAD_BYTES} bytes")
    return data


def _validate_topic(topic: str) -> str:
    if not _TOPIC.fullmatch(topic):
        raise PushInputError("topic must be 1 to 32 base64url characters")
    return topic


def _seconds_until(now: datetime, expires_at: datetime) -> float:
    """Seconds from `now` to `expires_at`, compared as UTC instants."""
    if now.utcoffset() is None or expires_at.utcoffset() is None:
        raise PushInputError("now and expires_at must be timezone-aware")
    return (expires_at.astimezone(UTC) - now.astimezone(UTC)).total_seconds()


class _SendTimeline:
    """Monotonic clock for one send: the budget and the message TTL both run down."""

    def __init__(
        self,
        clock: Clock,
        budget_seconds: float,
        now: datetime,
        expires_at: datetime,
    ) -> None:
        self._clock = clock
        self._started = clock()
        self._budget_end = self._started + budget_seconds
        self._relevance_at_start = _seconds_until(now, expires_at)
        self._now = now.astimezone(UTC)

    def ttl_seconds(self) -> int:
        """Remaining relevance time, rounded down, clamped to [0, MAX_TTL_SECONDS]."""
        elapsed = self._clock() - self._started
        remaining = math.floor(self._relevance_at_start - elapsed)
        return min(max(remaining, 0), MAX_TTL_SECONDS)

    def current_instant(self) -> datetime:
        return self._now + timedelta(seconds=self._clock() - self._started)

    def stage_timeout(self, cap: float) -> float:
        """Time for one stage: `cap`, but never past the send budget."""
        return self.bounded_timeout(self._clock() + cap)

    def bounded_timeout(self, deadline: float) -> float:
        """Time left before an absolute monotonic deadline and the send budget."""
        remaining = min(deadline, self._budget_end) - self._clock()
        if remaining <= 0:
            raise _BudgetExhausted()
        return remaining

    def deadline(self, cap: float) -> float:
        return self._clock() + cap


def _retry_after_seconds(value: str | None, now: datetime) -> int | None:
    """Parse a Retry-After delay in seconds or as an HTTP date; None if invalid."""
    if value is None:
        return None
    value = value.strip()
    if value.isascii() and value.isdigit():
        if len(value) > 10:
            return None
        seconds = int(value)
    else:
        try:
            when = email.utils.parsedate_to_datetime(value)
        except (TypeError, ValueError, IndexError):
            return None
        if when.tzinfo is None:
            return None
        seconds = math.ceil((when.astimezone(UTC) - now).total_seconds())
    return min(max(seconds, 0), MAX_RETRY_AFTER_SECONDS)


def _outcome_for_status(
    status: int, retry_after: str | None, now: datetime
) -> PushOutcome:
    diagnostic = f"push service returned HTTP {status}"
    if 200 <= status < 300:
        return PushOutcome(PushOutcomeKind.ACCEPTED, status, diagnostic=diagnostic)
    if status in (408, 429) or 500 <= status <= 599:
        return PushOutcome(
            PushOutcomeKind.RETRY_LATER,
            status,
            retry_after_seconds=_retry_after_seconds(retry_after, now),
            diagnostic=diagnostic,
        )
    if status in (404, 410):
        return PushOutcome(PushOutcomeKind.ENDPOINT_GONE, status, diagnostic=diagnostic)
    if status in (401, 403):
        return PushOutcome(
            PushOutcomeKind.CONFIGURATION_PAUSE, status, diagnostic=diagnostic
        )
    # Redirects (3xx) also land here: they are refused, never followed.
    return PushOutcome(PushOutcomeKind.PERMANENT_FAILURE, status, diagnostic=diagnostic)


def _parse_head(block: bytes) -> tuple[int, str | None]:
    """Status and first Retry-After from one complete response head block."""
    if len(block) > _MAX_RESPONSE_HEAD_BYTES:
        raise _ResponseError("response head is too large")
    unbroken = block.replace(b"\r\n", b"")
    if b"\r" in unbroken or b"\n" in unbroken:
        raise _ResponseError("response head has a bare line break")
    first_line, *header_lines = block.split(b"\r\n")
    status_match = _STATUS_LINE.fullmatch(first_line)
    if status_match is None:
        raise _ResponseError("response status line is malformed")
    status = int(status_match.group(1))
    if not 100 <= status <= 599:
        raise _ResponseError("response status is out of range")
    retry_after: str | None = None
    for line in header_lines:
        header = _HEADER_LINE.fullmatch(line)
        if header is None:
            raise _ResponseError("response header is malformed")
        if retry_after is None and header.group(1).lower() == b"retry-after":
            retry_after = header.group(2).decode("latin-1")
    return status, retry_after


def _read_response_head(
    stream: ByteStream, timeline: _SendTimeline, read_timeout: float
) -> tuple[int, str | None]:
    """Status and Retry-After of the final response head. The body is never parsed.

    Interim 1xx heads are skipped, up to a small bound. Each recv waits no longer
    than the head deadline or the send budget allows.
    """
    head_deadline = timeline.deadline(read_timeout)
    buffer = bytearray()
    interim = 0
    while True:
        while b"\r\n\r\n" not in buffer:
            if len(buffer) > _MAX_RESPONSE_HEAD_BYTES:
                raise _ResponseError("response head is too large")
            stream.settimeout(timeline.bounded_timeout(head_deadline))
            chunk = stream.recv(1024)
            if not chunk:
                raise _ResponseError("connection closed before response head")
            buffer.extend(chunk)
        # Bytes after the head are body or the next head; only the head is read.
        block, _, rest = bytes(buffer).partition(b"\r\n\r\n")
        status, retry_after = _parse_head(block)
        if status >= 200:
            return status, retry_after
        interim += 1
        if interim > _MAX_INTERIM_RESPONSES:
            raise _ResponseError("too many interim responses")
        buffer = bytearray(rest)


def _build_request(
    endpoint: _ParsedEndpoint,
    body: bytes,
    ttl: int,
    topic: str,
    authorization: str,
) -> bytes:
    lines = [
        f"POST {endpoint.path} HTTP/1.1",
        f"Host: {endpoint.host}",
        "Content-Encoding: aes128gcm",
        f"Content-Length: {len(body)}",
        f"TTL: {ttl}",
        "Urgency: normal",
        f"Topic: {topic}",
        f"Authorization: {authorization}",
        "Connection: close",
    ]
    head = "\r\n".join(lines) + "\r\n\r\n"
    return head.encode("ascii") + body


class _Lookup:
    """Result slot shared by one DNS worker thread and its caller."""

    def __init__(self) -> None:
        self.done = threading.Event()
        self.addresses: tuple[str, ...] = ()
        self.error: BaseException | None = None


def _system_addresses(host: str, timeout: float) -> tuple[str, ...]:
    """Resolve on a daemon worker so the caller can stop waiting after `timeout`.

    Capacity is process-wide (`_DNS_WORKERS`). When it is full, the call fails
    at once. A late answer is only stored in its `_Lookup` and dropped; it never
    causes a connect or a send. The stdlib lookup cannot be cancelled, so a stuck
    resolver can hold at most `_DNS_WORKERS` slots indefinitely.
    """
    if not _DNS_SLOTS.acquire(blocking=False):
        raise _ResolverUnavailable("DNS resolver capacity is busy")
    lookup = _Lookup()

    def run() -> None:
        try:
            infos = socket.getaddrinfo(host, _HTTPS_PORT, type=socket.SOCK_STREAM)
            addresses = (info[4][0] for info in infos)
            lookup.addresses = tuple(a for a in addresses if isinstance(a, str))
        except BaseException as exc:  # noqa: BLE001 - re-raised in the caller's thread.
            lookup.error = exc
        finally:
            _DNS_SLOTS.release()
            lookup.done.set()

    try:
        threading.Thread(target=run, name="push-dns", daemon=True).start()
    except RuntimeError:
        _DNS_SLOTS.release()
        raise _ResolverUnavailable("DNS worker could not start") from None
    if not lookup.done.wait(timeout):
        raise _ResolverUnavailable("DNS lookup did not finish in its wait")
    if lookup.error is not None:
        raise lookup.error
    return lookup.addresses


def _tls_context() -> ssl.SSLContext:
    """Default verification: hostname check and system CA store, TLS 1.2 or later.

    Built without `create_default_context`, which honours SSLKEYLOGFILE and would
    write session secrets to a file.
    """
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    context.load_default_certs(ssl.Purpose.SERVER_AUTH)
    context.verify_mode = ssl.CERT_REQUIRED
    context.check_hostname = True
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    return context


def _open_tls_stream(
    address: str, server_hostname: str, timeout: float
) -> ssl.SSLSocket:
    """Connect to one validated IP literal, then handshake. No DNS lookup happens here.

    `timeout` bounds the connect and the TLS handshake together. The socket
    timeout is the total handshake duration, so the handshake gets only what
    the connect left over.
    """
    family = socket.AF_INET6 if ":" in address else socket.AF_INET
    raw = socket.socket(family, socket.SOCK_STREAM)
    try:
        raw.settimeout(timeout)
        started = time.monotonic()
        raw.connect((address, _HTTPS_PORT))
        remaining = timeout - (time.monotonic() - started)
        if remaining <= 0:
            raise TimeoutError("connect used the whole timeout")
        raw.settimeout(remaining)
        return _tls_context().wrap_socket(raw, server_hostname=server_hostname)
    except BaseException:
        with contextlib.suppress(OSError):
            raw.close()
        raise


def _close_quietly(stream: ByteStream) -> None:
    """Close after the outcome is decided. A close error must not replace it."""
    with contextlib.suppress(OSError):
        stream.close()


class PushSender:
    """Sends one encrypted, VAPID-signed message. Holds no retry state."""

    def __init__(
        self,
        config: PushConfig,
        *,
        resolve_host: AddressResolver = _system_addresses,
        open_stream: StreamOpener = _open_tls_stream,
        clock: Clock = time.monotonic,
        budget_seconds: float = 20.0,
        connect_timeout: float = 5.0,
        read_timeout: float = 10.0,
    ) -> None:
        for timeout in (budget_seconds, connect_timeout, read_timeout):
            if not 0 < timeout <= MAX_TIMEOUT_SECONDS:
                raise PushConfigError("push timeouts must be positive and bounded")
        self._vapid = Vapid.from_raw(config.vapid_private_key.encode("ascii"))
        self._contact = config.vapid_contact
        self._resolve_host = resolve_host
        self._open_stream = open_stream
        self._clock = clock
        self._budget_seconds = budget_seconds
        self._connect_timeout = connect_timeout
        self._read_timeout = read_timeout

    def send(
        self,
        subscription: PushSubscription,
        payload: str,
        *,
        topic: str,
        now: datetime,
        expires_at: datetime,
    ) -> PushOutcome:
        body_plain = _encode_payload(payload)
        topic = _validate_topic(topic)
        timeline = _SendTimeline(self._clock, self._budget_seconds, now, expires_at)
        if timeline.ttl_seconds() == 0:
            return PushOutcome(
                PushOutcomeKind.EXPIRED, diagnostic="expired before send"
            )
        endpoint = _parse_endpoint(subscription.endpoint)

        try:
            resolved = self._resolve_host(
                endpoint.host, timeline.stage_timeout(_DNS_TIMEOUT_SECONDS)
            )
        except (OSError, _ResolverUnavailable, _BudgetExhausted):
            return PushOutcome(
                PushOutcomeKind.RETRY_LATER,
                diagnostic="DNS lookup failed or did not finish",
            )
        answers = tuple(dict.fromkeys(resolved))
        if not answers:
            return PushOutcome(
                PushOutcomeKind.RETRY_LATER, diagnostic="no host address"
            )
        if not all(_is_public_address(address) for address in answers):
            return PushOutcome(
                PushOutcomeKind.ENDPOINT_REJECTED,
                diagnostic="provider host resolves outside public addresses",
            )

        body = WebPusher(
            {
                "endpoint": subscription.endpoint,
                "keys": {"p256dh": subscription.p256dh, "auth": subscription.auth},
            }
        ).encode(body_plain, "aes128gcm")["body"]

        for address in answers[:MAX_CONNECT_ATTEMPTS]:
            try:
                stream = self._open_stream(
                    address,
                    endpoint.host,
                    timeline.stage_timeout(self._connect_timeout),
                )
            except ssl.SSLCertVerificationError:
                # A certificate mismatch is not a transient network fault; stop.
                return PushOutcome(
                    PushOutcomeKind.ENDPOINT_REJECTED,
                    diagnostic="TLS certificate does not match the provider host",
                )
            except _BudgetExhausted:
                break
            except OSError:
                # Nothing was written, so a later attempt cannot duplicate a send.
                continue
            return self._exchange(stream, timeline, endpoint, body, topic)
        return PushOutcome(
            PushOutcomeKind.RETRY_LATER,
            diagnostic="could not connect to a validated address",
        )

    def _authorization(self, host: str, timeline: _SendTimeline) -> str:
        claims = {
            "aud": f"https://{host}",
            "sub": self._contact,
            "exp": int(timeline.current_instant().timestamp()) + _VAPID_JWT_SECONDS,
        }
        return self._vapid.sign(claims)["Authorization"]

    def _exchange(
        self,
        stream: ByteStream,
        timeline: _SendTimeline,
        endpoint: _ParsedEndpoint,
        body: bytes,
        topic: str,
    ) -> PushOutcome:
        try:
            return self._write_and_read(stream, timeline, endpoint, body, topic)
        finally:
            _close_quietly(stream)

    def _write_and_read(
        self,
        stream: ByteStream,
        timeline: _SendTimeline,
        endpoint: _ParsedEndpoint,
        body: bytes,
        topic: str,
    ) -> PushOutcome:
        # Signing reads the clock and can take time, so the TTL and the budget
        # are checked again after it, immediately before the write.
        authorization = self._authorization(endpoint.host, timeline)
        ttl = timeline.ttl_seconds()
        if ttl == 0:
            return PushOutcome(
                PushOutcomeKind.EXPIRED, diagnostic="expired before write"
            )
        try:
            write_timeout = timeline.stage_timeout(self._read_timeout)
        except _BudgetExhausted:
            return PushOutcome(
                PushOutcomeKind.RETRY_LATER,
                diagnostic="send budget ended before the write",
            )
        request = _build_request(endpoint, body, ttl, topic, authorization)
        try:
            stream.settimeout(write_timeout)
            stream.sendall(request)
            status, retry_after = _read_response_head(
                stream, timeline, self._read_timeout
            )
        except (OSError, _ResponseError, _BudgetExhausted):
            # The request may have been accepted even though no answer arrived.
            return PushOutcome(
                PushOutcomeKind.AMBIGUOUS,
                diagnostic="no final response after the request was written",
            )
        return _outcome_for_status(status, retry_after, timeline.current_instant())

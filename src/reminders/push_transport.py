"""Synchronous Web Push sender for one message to one subscription.

The module encrypts a payload (RFC 8291 `aes128gcm`), signs VAPID headers
(RFC 8292) and sends one HTTPS POST to a provider push endpoint (RFC 8030). It
returns a typed `PushOutcome`. It has no retry loop, scheduler, quota or
database access.

Callers must revalidate the saved room grant, room/list/item state, quiet
hours, pause, quota and spacing reservations immediately before dispatch and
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

Network policy: DNS is resolved once per send. Every answer must be a public
global IP address. One private, reserved or unparseable answer rejects the
endpoint. The socket connects only to validated addresses from that answer.
TLS uses the original host name for SNI and certificate verification, and the
HTTP Host header carries the same name. Redirects are not followed. The
environment's proxy settings are not used.
"""

import base64
import email.utils
import ipaddress
import math
import re
import socket
import ssl
import time
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import datetime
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
_VAPID_JWT_MAX_SECONDS = 12 * 60 * 60
_MAX_RESPONSE_HEAD_BYTES = 8192
_P256DH_RAW_LENGTH = 65
_AUTH_SECRET_LENGTH = 16
_APPLE_PUSH_SUFFIX = ".push.apple.com"
_PROVIDER_HOSTS = frozenset({"fcm.googleapis.com", "updates.push.services.mozilla.com"})
_NAT64_PREFIX = ipaddress.ip_network("64:ff9b::/96")

_BASE64URL = re.compile(r"[A-Za-z0-9_-]+")
_VAPID_PRIVATE_KEY = re.compile(r"[A-Za-z0-9_-]{43}")
_MAILTO_CONTACT = re.compile(r"mailto:[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+")
_TOPIC = re.compile(r"[A-Za-z0-9_-]{1,32}")
# No query, fragment, userinfo or percent-encoding: provider paths are plain.
_ENDPOINT = re.compile(r"https://([a-z0-9.-]+)(:443)?(/[A-Za-z0-9._~!$&'()*+,;=:/-]*)")
_ORIGIN = re.compile(r"https://([a-z0-9.-]+)")
_HOST_LABEL = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")
_STATUS_LINE = re.compile(rb"HTTP/1\.[01] (\d{3})(?: |$)")

_ENDPOINT_REFUSED = "push endpoint is not an allowed provider HTTPS URL"
_KEYS_MALFORMED = "push subscription keys are malformed"


class PushConfigError(ValueError):
    """Push configuration is missing or invalid. The message never echoes input."""


class PushSubscriptionError(ValueError):
    """A stored or submitted subscription is invalid. Never echoes its values."""


class PushInputError(ValueError):
    """A caller-supplied message, topic or time is invalid."""


class PushOutcomeKind(StrEnum):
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


AddressResolver = Callable[[str], Sequence[str]]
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
        if not isinstance(self.vapid_private_key, str) or not (
            _VAPID_PRIVATE_KEY.fullmatch(self.vapid_private_key)
        ):
            raise PushConfigError("VAPID private key is malformed")
        try:
            vapid = Vapid.from_raw(self.vapid_private_key.encode("ascii"))
        except ValueError as exc:
            raise PushConfigError("VAPID private key is not a valid P-256 key") from exc
        if not isinstance(self.vapid_contact, str) or not (
            len(self.vapid_contact) <= 254
            and _MAILTO_CONTACT.fullmatch(self.vapid_contact)
        ):
            raise PushConfigError("VAPID contact must be a mailto: address")
        try:
            # The library enforces its own `sub` rules at signing time; check now.
            vapid.sign({"aud": "https://fcm.googleapis.com", "sub": self.vapid_contact})
        except VapidException as exc:
            raise PushConfigError("VAPID contact is rejected by the signer") from exc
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


def _decode_unpadded(value: str, expected_length: int) -> bytes:
    """Decode canonical unpadded base64url of an exact byte length."""
    try:
        raw = base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))
    except ValueError as exc:
        raise PushSubscriptionError(_KEYS_MALFORMED) from exc
    if len(raw) != expected_length or _encode_unpadded(raw) != value:
        raise PushSubscriptionError(_KEYS_MALFORMED)
    return raw


def _decode_p256dh(value: object) -> bytes:
    if not isinstance(value, str) or not _BASE64URL.fullmatch(value):
        raise PushSubscriptionError(_KEYS_MALFORMED)
    raw = _decode_unpadded(value, _P256DH_RAW_LENGTH)
    if raw[0] != 0x04:
        raise PushSubscriptionError(_KEYS_MALFORMED)
    try:
        ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), raw)
    except ValueError as exc:
        raise PushSubscriptionError(_KEYS_MALFORMED) from exc
    return raw


def _decode_auth(value: object) -> bytes:
    if not isinstance(value, str) or not _BASE64URL.fullmatch(value):
        raise PushSubscriptionError(_KEYS_MALFORMED)
    return _decode_unpadded(value, _AUTH_SECRET_LENGTH)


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
    except UnicodeEncodeError as exc:
        raise PushInputError("payload must be valid UTF-8 text") from exc
    if not data:
        raise PushInputError("payload must not be empty")
    if len(data) > MAX_PAYLOAD_BYTES:
        raise PushInputError(f"payload must be at most {MAX_PAYLOAD_BYTES} bytes")
    return data


def _validate_topic(topic: str) -> str:
    if not _TOPIC.fullmatch(topic):
        raise PushInputError("topic must be 1 to 32 base64url characters")
    return topic


def _ttl_seconds(now: datetime, expires_at: datetime) -> int:
    """Remaining relevance time, clamped to [0, MAX_TTL_SECONDS]. Rounds down."""
    if now.utcoffset() is None or expires_at.utcoffset() is None:
        raise PushInputError("now and expires_at must be timezone-aware")
    remaining = math.floor((expires_at - now).total_seconds())
    return min(max(remaining, 0), MAX_TTL_SECONDS)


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
        seconds = math.ceil((when - now).total_seconds())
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


def _read_response_head(stream: ByteStream, deadline: float) -> tuple[int, str | None]:
    """Read status and Retry-After only. The body is never read."""
    head = bytearray()
    while b"\r\n\r\n" not in head:
        if time.monotonic() > deadline:
            raise _ResponseError("response head read exceeded its deadline")
        chunk = stream.recv(1024)
        if not chunk:
            raise _ResponseError("connection closed before response head")
        head.extend(chunk)
        if len(head) > _MAX_RESPONSE_HEAD_BYTES:
            raise _ResponseError("response head is too large")
    block = bytes(head).split(b"\r\n\r\n", 1)[0]
    first_line, *header_lines = block.split(b"\r\n")
    status_match = _STATUS_LINE.match(first_line)
    if status_match is None:
        raise _ResponseError("response status line is malformed")
    retry_after: str | None = None
    for line in header_lines:
        name, separator, value = line.partition(b":")
        if separator and name.strip().lower() == b"retry-after":
            retry_after = value.strip().decode("latin-1")
            break
    return int(status_match.group(1)), retry_after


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


def _system_addresses(host: str) -> tuple[str, ...]:
    infos = socket.getaddrinfo(host, _HTTPS_PORT, type=socket.SOCK_STREAM)
    addresses = [info[4][0] for info in infos]
    return tuple(address for address in addresses if isinstance(address, str))


def _tls_context() -> ssl.SSLContext:
    """Default verification: hostname check and system CA store, TLS 1.2 or later."""
    context = ssl.create_default_context()
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    return context


def _open_tls_stream(
    address: str, server_hostname: str, timeout: float
) -> ssl.SSLSocket:
    """Connect to one validated IP literal. No DNS lookup happens here."""
    family = socket.AF_INET6 if ":" in address else socket.AF_INET
    raw = socket.socket(family, socket.SOCK_STREAM)
    try:
        raw.settimeout(timeout)
        raw.connect((address, _HTTPS_PORT))
        return _tls_context().wrap_socket(raw, server_hostname=server_hostname)
    except BaseException:
        raw.close()
        raise


class PushSender:
    """Sends one encrypted, VAPID-signed message. Holds no retry state."""

    def __init__(
        self,
        config: PushConfig,
        *,
        resolve_host: AddressResolver = _system_addresses,
        open_stream: StreamOpener = _open_tls_stream,
        connect_timeout: float = 5.0,
        read_timeout: float = 10.0,
    ) -> None:
        for timeout in (connect_timeout, read_timeout):
            if not 0 < timeout <= MAX_TIMEOUT_SECONDS:
                raise PushConfigError("push timeouts must be positive and bounded")
        self._vapid = Vapid.from_raw(config.vapid_private_key.encode("ascii"))
        self._contact = config.vapid_contact
        self._resolve_host = resolve_host
        self._open_stream = open_stream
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
        ttl = _ttl_seconds(now, expires_at)
        if ttl == 0:
            return PushOutcome(
                PushOutcomeKind.EXPIRED, diagnostic="expired before send"
            )
        endpoint = _parse_endpoint(subscription.endpoint)

        try:
            answers = tuple(dict.fromkeys(self._resolve_host(endpoint.host)))
        except OSError:
            return PushOutcome(
                PushOutcomeKind.RETRY_LATER, diagnostic="DNS lookup failed"
            )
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
        authorization = self._authorization(endpoint.host, now, ttl)
        request = _build_request(endpoint, body, ttl, topic, authorization)

        for address in answers[:MAX_CONNECT_ATTEMPTS]:
            try:
                stream = self._open_stream(
                    address, endpoint.host, self._connect_timeout
                )
            except ssl.SSLCertVerificationError:
                # A certificate mismatch is not a transient network fault; stop.
                return PushOutcome(
                    PushOutcomeKind.ENDPOINT_REJECTED,
                    diagnostic="TLS certificate does not match the provider host",
                )
            except OSError:
                # Nothing was written, so a later attempt cannot duplicate a send.
                continue
            return self._exchange(stream, request, now)
        return PushOutcome(
            PushOutcomeKind.RETRY_LATER,
            diagnostic="could not connect to a validated address",
        )

    def _authorization(self, host: str, now: datetime, ttl: int) -> str:
        claims = {
            "aud": f"https://{host}",
            "sub": self._contact,
            "exp": int(now.timestamp()) + min(ttl, _VAPID_JWT_MAX_SECONDS),
        }
        return self._vapid.sign(claims)["Authorization"]

    def _exchange(
        self, stream: ByteStream, request: bytes, now: datetime
    ) -> PushOutcome:
        try:
            stream.settimeout(self._read_timeout)
            deadline = time.monotonic() + self._read_timeout
            stream.sendall(request)
            status, retry_after = _read_response_head(stream, deadline)
        except (OSError, _ResponseError):
            # The request may have been accepted even though no answer arrived.
            return PushOutcome(
                PushOutcomeKind.AMBIGUOUS,
                diagnostic="no final response after the request was written",
            )
        finally:
            stream.close()
        return _outcome_for_status(status, retry_after, now)

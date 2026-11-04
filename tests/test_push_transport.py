"""Deterministic tests for the Web Push transport.

No test touches the real network or a real server. DNS, sockets and clocks are
replaced by fakes, every key is generated in memory, and the TLS check uses an
in-memory handshake with a temporary self-signed certificate.
"""

import base64
import json
import os
import socket
import ssl
import threading
import traceback
from datetime import UTC, datetime, timedelta
from email.utils import format_datetime
from pathlib import Path
from types import SimpleNamespace
from zoneinfo import ZoneInfo

import pytest
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID
from http_ece import decrypt
from py_vapid import Vapid

from reminders import push_transport as pt
from reminders.push_transport import (
    MAX_PAYLOAD_BYTES,
    MAX_TTL_SECONDS,
    PushConfig,
    PushConfigError,
    PushInputError,
    PushOutcomeKind,
    PushSender,
    PushSubscription,
    PushSubscriptionError,
)

NOW = datetime(2026, 11, 4, 12, 0, tzinfo=UTC)
PUBLIC_IP = "8.8.8.8"
FCM_ENDPOINT = "https://fcm.googleapis.com/fcm/send/abc123"
MOZILLA_ENDPOINT = "https://updates.push.services.mozilla.com/wpush/v2/xyz"
APPLE_ENDPOINT = "https://web.push.apple.com/QXYZ"
JWT_MIN_LIFETIME = 60 * 60
JWT_MAX_LIFETIME = 12 * 60 * 60


def _b64url(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _make_private_key() -> tuple[ec.EllipticCurvePrivateKey, str]:
    key = ec.generate_private_key(ec.SECP256R1())
    raw = key.private_numbers().private_value.to_bytes(32, "big")
    return key, _b64url(raw)


def _make_subscription(endpoint: str = FCM_ENDPOINT) -> tuple[PushSubscription, object]:
    """Subscription plus the receiver's private key, for decrypting in tests."""
    receiver = ec.generate_private_key(ec.SECP256R1())
    public = receiver.public_key().public_bytes(
        serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint
    )
    subscription = PushSubscription(
        endpoint=endpoint,
        p256dh=_b64url(public),
        auth=_b64url(os.urandom(16)),
    )
    return subscription, receiver


_, TEST_VAPID_KEY = _make_private_key()
CONFIG = PushConfig(
    vapid_private_key=TEST_VAPID_KEY,
    vapid_contact="mailto:ops@example.com",
    app_origin="https://list.example.com",
)


class FakeClock:
    """Monotonic clock that moves only when a test advances it."""

    def __init__(self) -> None:
        self.now = 1_000.0

    def __call__(self) -> float:
        return self.now

    def advance(self, seconds: float) -> None:
        self.now += seconds


class FakeStream:
    """Replays a canned response and records what was written."""

    def __init__(
        self,
        response: bytes = b"HTTP/1.1 201 Created\r\n\r\n",
        close_error: OSError | None = None,
    ) -> None:
        self._response = response
        self._close_error = close_error
        self.written = bytearray()
        self.closed = False
        self.timeout: float | None = None

    def sendall(self, data: bytes, /) -> None:
        self.written.extend(data)

    def recv(self, bufsize: int, /) -> bytes:
        chunk, self._response = self._response[:bufsize], self._response[bufsize:]
        return chunk

    def settimeout(self, value: float | None, /) -> None:
        self.timeout = value

    def close(self) -> None:
        self.closed = True
        if self._close_error is not None:
            raise self._close_error


class FakeNetwork:
    """Fake DNS answers and a stream factory that records every connect."""

    def __init__(
        self,
        answers: list[str] | None = None,
        response: bytes = b"HTTP/1.1 201 Created\r\n\r\n",
        refuse: set[str] | None = None,
    ) -> None:
        self.answers = answers if answers is not None else [PUBLIC_IP]
        self.response = response
        self.refuse = refuse or set()
        self.lookups: list[str] = []
        self.connects: list[tuple[str, str, float]] = []
        self.streams: list[FakeStream] = []

    def resolve(self, host: str, timeout: float) -> list[str]:
        self.lookups.append(host)
        return list(self.answers)

    def open(self, address: str, server_hostname: str, timeout: float) -> FakeStream:
        self.connects.append((address, server_hostname, timeout))
        if address in self.refuse:
            raise ConnectionRefusedError("refused")
        stream = FakeStream(self.response)
        self.streams.append(stream)
        return stream


def _sender(
    network: FakeNetwork, clock: FakeClock | None = None, **options
) -> PushSender:
    return PushSender(
        CONFIG,
        resolve_host=network.resolve,
        open_stream=network.open,
        clock=clock or FakeClock(),
        **options,
    )


def _run(
    sender: PushSender,
    *,
    endpoint: str = FCM_ENDPOINT,
    now: datetime = NOW,
    expires_at: datetime = NOW + timedelta(hours=1),
    topic: str = "t",
):
    subscription, _ = _make_subscription(endpoint)
    return sender.send(subscription, "x", topic=topic, now=now, expires_at=expires_at)


def _send(
    network: FakeNetwork,
    endpoint: str = FCM_ENDPOINT,
    payload: str = "You have reminders. Open ListR.",
    expires_at: datetime = NOW + timedelta(hours=1),
    topic: str = "daily-summary",
    now: datetime = NOW,
):
    subscription, _ = _make_subscription(endpoint)
    return _sender(network).send(
        subscription,
        payload,
        topic=topic,
        now=now,
        expires_at=expires_at,
    )


def _sent_headers(stream: FakeStream) -> dict[str, str]:
    head = bytes(stream.written).split(b"\r\n\r\n", 1)[0].decode("ascii")
    lines = head.split("\r\n")[1:]
    return {
        name.strip().lower(): value.strip()
        for name, _, value in (line.partition(":") for line in lines)
    }


def _sent_body(stream: FakeStream) -> bytes:
    return bytes(stream.written).split(b"\r\n\r\n", 1)[1]


def _decode_jwt_claims(token: str) -> dict:
    payload = token.split(".")[1]
    padded = payload + "=" * (-len(payload) % 4)
    return json.loads(base64.urlsafe_b64decode(padded))


def _sent_claims(stream: FakeStream) -> dict:
    authorization = _sent_headers(stream)["authorization"]
    fields = dict(
        part.split("=", 1) for part in authorization.removeprefix("vapid ").split(",")
    )
    return _decode_jwt_claims(fields["t"])


def _assert_no_leak(error: BaseException, *secrets: str) -> None:
    text = "".join(traceback.format_exception(type(error), error, error.__traceback__))
    for secret in secrets:
        assert secret not in text


# --- Encryption and VAPID signing -------------------------------------------


def test_payload_round_trips_with_receiver_key_only() -> None:
    subscription, receiver = _make_subscription()
    network = FakeNetwork()

    _sender(network).send(
        subscription,
        "Hello reminders",
        topic="t1",
        now=NOW,
        expires_at=NOW + timedelta(minutes=30),
    )

    body = _sent_body(network.streams[0])
    plaintext = decrypt(
        body,
        private_key=receiver,
        auth_secret=base64.urlsafe_b64decode(subscription.auth + "=="),
        version="aes128gcm",
    )
    assert plaintext == b"Hello reminders"
    assert _sent_headers(network.streams[0])["content-encoding"] == "aes128gcm"


def test_vapid_authorization_verifies_with_public_key_and_claims() -> None:
    network = FakeNetwork()
    _send(network, expires_at=NOW + timedelta(hours=1))

    scheme_and_token = _sent_headers(network.streams[0])["authorization"]
    assert scheme_and_token.startswith("vapid t=")
    fields = dict(
        part.split("=", 1)
        for part in scheme_and_token.removeprefix("vapid ").split(",")
    )
    claims = _decode_jwt_claims(fields["t"])
    assert claims["aud"] == "https://fcm.googleapis.com"
    assert claims["sub"] == "mailto:ops@example.com"
    assert claims["exp"] <= int(NOW.timestamp()) + JWT_MAX_LIFETIME
    assert Vapid.verify(scheme_and_token)
    expected_public = Vapid.from_raw(TEST_VAPID_KEY.encode()).public_key.public_bytes(
        serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint
    )
    assert fields["k"] == _b64url(expected_public)


def test_vapid_audience_follows_each_allowed_provider_host() -> None:
    for endpoint, host in (
        (MOZILLA_ENDPOINT, "updates.push.services.mozilla.com"),
        (APPLE_ENDPOINT, "web.push.apple.com"),
    ):
        network = FakeNetwork()
        _send(network, endpoint=endpoint)
        claims = _sent_claims(network.streams[0])
        assert claims["aud"] == f"https://{host}"


def test_vapid_lifetime_is_independent_of_a_one_second_message_ttl() -> None:
    network = FakeNetwork()
    _send(network, expires_at=NOW + timedelta(seconds=1))

    headers = _sent_headers(network.streams[0])
    lifetime = _sent_claims(network.streams[0])["exp"] - int(NOW.timestamp())
    assert headers["ttl"] == "1"
    assert JWT_MIN_LIFETIME <= lifetime <= JWT_MAX_LIFETIME


# --- Time budget and TTL ----------------------------------------------------


def test_ttl_is_remaining_relevance_time_rounded_down() -> None:
    network = FakeNetwork()
    _send(network, expires_at=NOW + timedelta(seconds=90, milliseconds=900))

    assert _sent_headers(network.streams[0])["ttl"] == "90"


def test_ttl_is_clamped_to_one_day() -> None:
    network = FakeNetwork()
    _send(network, expires_at=NOW + timedelta(days=30))

    assert _sent_headers(network.streams[0])["ttl"] == str(MAX_TTL_SECONDS)


def test_ttl_uses_utc_instants_across_a_dst_change() -> None:
    new_york = ZoneInfo("America/New_York")
    # 2026-03-08 clocks jump from 02:00 to 03:00, so this is one real hour.
    now = datetime(2026, 3, 8, 1, 30, tzinfo=new_york)
    expires_at = datetime(2026, 3, 8, 3, 30, tzinfo=new_york)
    network = FakeNetwork()
    _send(network, now=now, expires_at=expires_at)

    assert _sent_headers(network.streams[0])["ttl"] == "3600"


def test_ttl_is_recomputed_after_dns_time_is_spent() -> None:
    clock = FakeClock()
    network = FakeNetwork()

    def slow_resolve(host: str, timeout: float) -> list[str]:
        clock.advance(10)
        return network.resolve(host, timeout)

    sender = PushSender(
        CONFIG, resolve_host=slow_resolve, open_stream=network.open, clock=clock
    )
    _run(sender, expires_at=NOW + timedelta(seconds=60))

    assert _sent_headers(network.streams[0])["ttl"] == "50"


def test_message_expiring_during_connect_is_never_written() -> None:
    clock = FakeClock()
    stream = FakeStream()

    def slow_open(address: str, host: str, timeout: float) -> FakeStream:
        clock.advance(120)
        return stream

    sender = PushSender(
        CONFIG,
        resolve_host=lambda host, timeout: [PUBLIC_IP],
        open_stream=slow_open,
        clock=clock,
    )
    outcome = _run(sender, expires_at=NOW + timedelta(seconds=60))

    assert outcome.kind is PushOutcomeKind.EXPIRED
    assert stream.written == b""
    assert stream.closed is True


def _slow_signer(sender: PushSender, clock: FakeClock, delay: float) -> None:
    """Make signing take `delay` seconds on the fake clock, after the real signature."""
    real_sign = sender._vapid.sign

    def sign(claims: dict) -> dict:
        signed = real_sign(claims)
        clock.advance(delay)
        return signed

    sender._vapid.sign = sign  # type: ignore[method-assign]


def test_signer_delay_past_relevance_writes_nothing() -> None:
    clock = FakeClock()
    network = FakeNetwork()
    sender = _sender(network, clock=clock)
    _slow_signer(sender, clock, delay=70)

    outcome = _run(sender, expires_at=NOW + timedelta(seconds=60))

    assert outcome.kind is PushOutcomeKind.EXPIRED
    assert network.streams[0].written == b""
    assert network.streams[0].closed is True


def test_signer_delay_past_send_budget_writes_nothing() -> None:
    clock = FakeClock()
    network = FakeNetwork()
    sender = _sender(network, clock=clock, budget_seconds=60.0)
    _slow_signer(sender, clock, delay=65)

    outcome = _run(sender, expires_at=NOW + timedelta(seconds=300))

    assert outcome.kind is PushOutcomeKind.RETRY_LATER
    assert network.streams[0].written == b""
    assert network.streams[0].closed is True


def test_signer_delay_within_budget_shrinks_the_emitted_ttl() -> None:
    clock = FakeClock()
    network = FakeNetwork()
    sender = _sender(network, clock=clock, budget_seconds=60.0)
    _slow_signer(sender, clock, delay=10)

    outcome = _run(sender, expires_at=NOW + timedelta(seconds=60))

    assert outcome.kind is PushOutcomeKind.ACCEPTED
    assert _sent_headers(network.streams[0])["ttl"] == "50"


def test_expired_message_is_not_sent() -> None:
    network = FakeNetwork()

    outcome = _send(network, expires_at=NOW)

    assert outcome.kind is PushOutcomeKind.EXPIRED
    assert network.lookups == []
    assert network.streams == []


def test_connect_attempts_share_the_send_budget() -> None:
    clock = FakeClock()
    attempts: list[float] = []

    def slow_refused(address: str, host: str, timeout: float) -> FakeStream:
        attempts.append(timeout)
        clock.advance(timeout)
        raise ConnectionRefusedError("refused")

    sender = PushSender(
        CONFIG,
        resolve_host=lambda host, timeout: ["8.8.8.8", "1.1.1.1", "9.9.9.9", "4.4.4.4"],
        open_stream=slow_refused,
        clock=clock,
        budget_seconds=12.0,
        connect_timeout=5.0,
    )

    outcome = _run(sender)

    assert outcome.kind is PushOutcomeKind.RETRY_LATER
    assert attempts == [5.0, 5.0, 2.0]


def test_connect_attempts_are_capped_at_four() -> None:
    clock = FakeClock()
    attempts: list[str] = []

    def refused(address: str, host: str, timeout: float) -> FakeStream:
        attempts.append(address)
        raise ConnectionRefusedError("refused")

    answers = ["8.8.8.8", "1.1.1.1", "9.9.9.9", "4.4.4.4", "8.8.4.4"]
    sender = PushSender(
        CONFIG,
        resolve_host=lambda host, timeout: answers,
        open_stream=refused,
        clock=clock,
        budget_seconds=60.0,
    )

    _run(sender)

    assert attempts == answers[:4]


def test_head_read_stops_at_its_own_deadline() -> None:
    clock = FakeClock()

    class TrickleStream(FakeStream):
        """One non-terminating byte per recv; each recv takes one second."""

        def __init__(self) -> None:
            super().__init__(b"")
            self.recv_calls = 0

        def recv(self, bufsize: int, /) -> bytes:
            self.recv_calls += 1
            clock.advance(1)
            return b"X"

    stream = TrickleStream()
    sender = PushSender(
        CONFIG,
        resolve_host=lambda host, timeout: [PUBLIC_IP],
        open_stream=lambda address, host, timeout: stream,
        clock=clock,
        read_timeout=3.0,
    )

    outcome = _run(sender)

    assert outcome.kind is PushOutcomeKind.AMBIGUOUS
    assert stream.recv_calls == 3
    assert stream.timeout == 1.0


# --- Input and configuration validation -------------------------------------


@pytest.mark.parametrize("topic", ["", "has space", "x" * 33, "bad/slash"])
def test_invalid_topic_is_rejected(topic: str) -> None:
    with pytest.raises(PushInputError):
        _send(FakeNetwork(), topic=topic)


def test_payload_limit_is_enforced_in_utf8_bytes() -> None:
    with pytest.raises(PushInputError):
        _send(FakeNetwork(), payload="x" * (MAX_PAYLOAD_BYTES + 1))
    # Multi-byte characters count by encoded size, not character count.
    with pytest.raises(PushInputError):
        _send(FakeNetwork(), payload="é" * (MAX_PAYLOAD_BYTES // 2 + 1))


def test_empty_payload_is_rejected() -> None:
    with pytest.raises(PushInputError):
        _send(FakeNetwork(), payload="")


def test_payload_encoding_error_does_not_chain_the_payload() -> None:
    token = os.urandom(8).hex()
    payload = "bad-\ud800-" + token
    with pytest.raises(PushInputError) as info:
        _send(FakeNetwork(), payload=payload)

    assert info.value.__cause__ is None
    assert info.value.__suppress_context__ is True
    _assert_no_leak(info.value, token)


def test_naive_datetime_is_rejected() -> None:
    with pytest.raises(PushInputError):
        _send(FakeNetwork(), expires_at=datetime(2026, 11, 4, 13, 0))


def test_config_rejects_malformed_vapid_key() -> None:
    token = os.urandom(8).hex()
    with pytest.raises(PushConfigError, match="malformed") as info:
        PushConfig(token, "mailto:ops@example.com", "https://list.example.com")
    _assert_no_leak(info.value, token)


def test_config_rejects_zero_and_out_of_range_vapid_scalars() -> None:
    zero_key = _b64url(bytes(32))
    order = 0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551
    order_key = _b64url(order.to_bytes(32, "big"))
    for key in (zero_key, order_key):
        with pytest.raises(PushConfigError) as info:
            PushConfig(key, "mailto:ops@example.com", "https://list.example.com")
        _assert_no_leak(info.value, key)


def test_config_rejects_non_canonical_vapid_key_encoding() -> None:
    alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
    last = TEST_VAPID_KEY[-1]
    # 43 characters carry 258 bits for 256 data bits: the low two bits of the
    # last character are padding and must be zero.
    flipped = alphabet[alphabet.index(last) ^ 1]
    non_canonical = TEST_VAPID_KEY[:-1] + flipped
    with pytest.raises(PushConfigError):
        PushConfig(non_canonical, "mailto:ops@example.com", "https://list.example.com")


def test_config_rejects_invalid_contact_and_origin() -> None:
    for contact in ("ops@example.com", "https://example.com", "mailto:"):
        with pytest.raises(PushConfigError):
            PushConfig(TEST_VAPID_KEY, contact, "https://list.example.com")
    for origin in (
        "http://list.example.com",
        "https://list.example.com/",
        "https://list.example.com:8443",
        "https://user@list.example.com",
        "https://192.0.2.10",
        "https://list.example.com?x=1",
        "https://localhost",
    ):
        with pytest.raises(PushConfigError):
            PushConfig(TEST_VAPID_KEY, "mailto:ops@example.com", origin)


def test_config_repr_never_shows_private_key() -> None:
    assert TEST_VAPID_KEY not in repr(CONFIG)
    assert "<redacted>" in repr(CONFIG)


def test_subscription_repr_never_shows_endpoint_or_keys() -> None:
    subscription, _ = _make_subscription()
    text = repr(subscription)
    assert subscription.endpoint not in text
    assert subscription.p256dh not in text
    assert subscription.auth not in text


def test_sender_rejects_unbounded_timeouts() -> None:
    for timeout in (0, -1, 61):
        with pytest.raises(PushConfigError):
            PushSender(CONFIG, budget_seconds=timeout)
        with pytest.raises(PushConfigError):
            PushSender(CONFIG, connect_timeout=timeout)
        with pytest.raises(PushConfigError):
            PushSender(CONFIG, read_timeout=timeout)


# --- Subscription key and endpoint validation -------------------------------


def test_subscription_rejects_wrong_length_or_padded_keys() -> None:
    _, receiver = _make_subscription()
    public = receiver.public_key().public_bytes(
        serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint
    )
    good_auth = _b64url(os.urandom(16))
    with pytest.raises(PushSubscriptionError):
        PushSubscription(FCM_ENDPOINT, _b64url(public[:64]), good_auth)
    with pytest.raises(PushSubscriptionError):
        PushSubscription(FCM_ENDPOINT, _b64url(public) + "==", good_auth)
    with pytest.raises(PushSubscriptionError):
        PushSubscription(FCM_ENDPOINT, _b64url(public), _b64url(b"x" * 15))


def test_subscription_rejects_p256dh_not_on_curve() -> None:
    bogus = b"\x04" + b"\x01" * 64
    with pytest.raises(PushSubscriptionError):
        PushSubscription(FCM_ENDPOINT, _b64url(bogus), _b64url(os.urandom(16)))


def test_oversized_key_strings_are_rejected_without_decoding() -> None:
    token = os.urandom(8).hex()
    huge = token + "A" * 1_000_000
    with pytest.raises(PushSubscriptionError) as info:
        PushSubscription(FCM_ENDPOINT, huge, _b64url(os.urandom(16)))

    assert info.value.__context__ is None
    _assert_no_leak(info.value, token)


def test_subscription_key_errors_do_not_echo_values() -> None:
    token = os.urandom(8).hex()
    with pytest.raises(PushSubscriptionError) as info:
        PushSubscription(FCM_ENDPOINT, token, _b64url(os.urandom(16)))
    _assert_no_leak(info.value, token)


@pytest.mark.parametrize(
    "endpoint",
    [
        "http://fcm.googleapis.com/fcm/send/abc",
        "HTTPS://fcm.googleapis.com/fcm/send/abc",
        "https://FCM.googleapis.com/fcm/send/abc",
        "https://user:pass@fcm.googleapis.com/fcm/send/abc",
        "https://fcm.googleapis.com:8443/fcm/send/abc",
        "https://fcm.googleapis.com/fcm/send/abc#frag",
        "https://fcm.googleapis.com/fcm/send/abc?x=1",
        "https://fcm.googleapis.com/fcm/send/%2e%2e/abc",
        "https://fcm.googleapis.com/fcm/send/../abc",
        "https://fcm.googleapis.com/fcm//abc",
        "https://evil-fcm.googleapis.com.attacker.example/send",
        "https://fcm.googleapis.com.attacker.example/send",
        "https://attackerfcm.googleapis.com/send",
        "https://push.apple.com/send",
        "https://localhost/send",
        "https://127.0.0.1/send",
        "https://127.1/send",
        "https://[::1]/send",
        "https://169.254.169.254/latest/meta-data/",
        "https://metadata.google.internal/computeMetadata/v1/",
        "https://10.0.0.5/send",
        "https://xn--fcm-googleapis.com/send",
        "https://fcm.googleapis.com.:443/send",
        "https://fcm\u200b.googleapis.com/send",
        "https://" + "a" * 260 + ".googleapis.com/send",
        "https://fcm.googleapis.com/" + "a" * 2100,
        "",
    ],
)
def test_endpoint_outside_allowlist_or_structure_is_refused(endpoint: str) -> None:
    with pytest.raises(PushSubscriptionError) as info:
        PushSubscription(endpoint, _b64url(b"\x04" + b"\x01" * 64), _b64url(b"x" * 16))
    assert endpoint not in str(info.value) or endpoint == ""


def test_apple_wildcard_requires_a_label_before_suffix() -> None:
    with pytest.raises(PushSubscriptionError):
        PushSubscription(
            "https://push.apple.com/send",
            _b64url(b"\x04" + b"\x01" * 64),
            _b64url(b"x" * 16),
        )


def test_allowed_provider_endpoints_construct_without_dns() -> None:
    _, receiver = _make_subscription()
    public = receiver.public_key().public_bytes(
        serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint
    )
    for endpoint in (FCM_ENDPOINT, MOZILLA_ENDPOINT, APPLE_ENDPOINT):
        PushSubscription(endpoint, _b64url(public), _b64url(os.urandom(16)))


# --- Bounded DNS resolver ----------------------------------------------------


@pytest.fixture
def hung_resolver(monkeypatch):
    """Patch getaddrinfo so each lookup blocks until the test releases it."""
    release = threading.Event()
    entered = threading.Semaphore(0)
    finished = threading.Semaphore(0)

    def blocking_getaddrinfo(host, port, type=0):
        entered.release()
        try:
            release.wait(10)
            return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (PUBLIC_IP, 443))]
        finally:
            finished.release()

    monkeypatch.setattr(pt.socket, "getaddrinfo", blocking_getaddrinfo)
    yield SimpleNamespace(release=release, entered=entered, finished=finished)
    release.set()
    # Every held slot must come back once the stuck lookups return.
    for _ in range(pt._DNS_WORKERS):
        assert pt._DNS_SLOTS.acquire(timeout=10)
    for _ in range(pt._DNS_WORKERS):
        pt._DNS_SLOTS.release()


def test_dns_wait_is_bounded_and_returns_retry_for_the_sender(hung_resolver) -> None:
    sender = PushSender(
        CONFIG,
        resolve_host=pt._system_addresses,
        open_stream=FakeNetwork().open,
        budget_seconds=0.2,
    )

    outcome = _run(sender)

    assert outcome.kind is PushOutcomeKind.RETRY_LATER
    assert hung_resolver.entered.acquire(timeout=5)


def test_saturated_dns_capacity_fails_fast_without_new_threads(hung_resolver) -> None:
    host = "fcm.googleapis.com"
    for _ in range(pt._DNS_WORKERS):
        with pytest.raises(pt._ResolverUnavailable):
            pt._system_addresses(host, 0.05)
    for _ in range(pt._DNS_WORKERS):
        assert hung_resolver.entered.acquire(timeout=5)

    threads_before = threading.active_count()
    with pytest.raises(pt._ResolverUnavailable):
        pt._system_addresses(host, 5.0)
    assert threading.active_count() == threads_before


def test_late_dns_answer_never_triggers_a_connect(hung_resolver) -> None:
    network = FakeNetwork()
    sender = PushSender(
        CONFIG,
        resolve_host=pt._system_addresses,
        open_stream=network.open,
        budget_seconds=0.1,
    )

    outcome = _run(sender)
    hung_resolver.release.set()

    assert outcome.kind is PushOutcomeKind.RETRY_LATER
    assert hung_resolver.finished.acquire(timeout=5)
    assert network.connects == []


def test_unexpected_dns_error_propagates_to_the_caller(monkeypatch) -> None:
    token = os.urandom(8).hex()

    def broken_getaddrinfo(host, port, type=0):
        raise RuntimeError(token)

    monkeypatch.setattr(pt.socket, "getaddrinfo", broken_getaddrinfo)
    with pytest.raises(RuntimeError) as info:
        pt._system_addresses("fcm.googleapis.com", 5.0)
    assert str(info.value) == token

    # The failed lookup released its slot, so later lookups still run.
    monkeypatch.setattr(
        pt.socket,
        "getaddrinfo",
        lambda host, port, type=0: [
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", (PUBLIC_IP, 443))
        ],
    )
    assert pt._system_addresses("fcm.googleapis.com", 5.0) == (PUBLIC_IP,)


def test_resolver_capacity_error_from_the_resolver_is_retry() -> None:
    def busy(host: str, timeout: float) -> list[str]:
        raise pt._ResolverUnavailable("busy")

    sender = PushSender(CONFIG, resolve_host=busy, open_stream=FakeNetwork().open)

    assert _run(sender).kind is PushOutcomeKind.RETRY_LATER


# --- Actual-connect DNS, TLS and redirect policy ----------------------------


def test_private_or_mixed_dns_answers_are_refused_before_connect() -> None:
    for answers in (
        ["10.1.2.3"],
        ["169.254.169.254"],
        ["127.0.0.1"],
        ["::1"],
        ["fe80::1"],
        ["fc00::1"],
        ["::ffff:10.0.0.1"],
        ["64:ff9b::a00:1"],
        ["2002:0a00:0001::1"],
        ["8.8.8.8", "10.0.0.1"],
        ["not-an-ip"],
    ):
        network = FakeNetwork(answers=answers)
        outcome = _send(network)
        assert outcome.kind is PushOutcomeKind.ENDPOINT_REJECTED, answers
        assert network.connects == [], answers


def test_public_ipv6_answer_is_accepted_and_connected_by_literal() -> None:
    network = FakeNetwork(answers=["2606:4700:4700::1111"])
    _send(network)

    assert network.connects[0][0] == "2606:4700:4700::1111"


def test_dns_is_resolved_once_and_connect_uses_only_validated_addresses() -> None:
    network = FakeNetwork(answers=[PUBLIC_IP, "1.1.1.1"])
    _send(network)

    assert network.lookups == ["fcm.googleapis.com"]
    assert {address for address, _, _ in network.connects} <= {PUBLIC_IP, "1.1.1.1"}


def test_dns_rebinding_between_check_and_connect_cannot_redirect_connect() -> None:
    """A second lookup that would return a private IP must never be used.

    The sender resolves once. A rebinding answer that only appears on a later
    lookup is never consulted, so the connect target stays the validated IP.
    """
    answers_by_call = [[PUBLIC_IP], ["10.9.9.9"]]
    lookups: list[str] = []

    def rebinding_resolver(host: str, timeout: float) -> list[str]:
        lookups.append(host)
        return answers_by_call[min(len(lookups) - 1, len(answers_by_call) - 1)]

    network = FakeNetwork()
    sender = PushSender(
        CONFIG,
        resolve_host=rebinding_resolver,
        open_stream=network.open,
    )
    _run(sender)

    assert len(lookups) == 1
    assert [address for address, _, _ in network.connects] == [PUBLIC_IP]


def test_tls_identity_uses_original_hostname_for_sni_and_host_header() -> None:
    network = FakeNetwork()
    _send(network, endpoint=MOZILLA_ENDPOINT)

    assert network.connects[0][1] == "updates.push.services.mozilla.com"
    headers = _sent_headers(network.streams[0])
    assert headers["host"] == "updates.push.services.mozilla.com"


def test_default_opener_wraps_socket_with_original_hostname(monkeypatch) -> None:
    """The real opener must pass the provider name to TLS, not the IP literal."""
    calls: dict[str, object] = {}

    class FakeRawSocket:
        def __init__(self, family, kind) -> None:
            calls["family"] = family

        def settimeout(self, value) -> None:
            calls["timeout"] = value

        def connect(self, address) -> None:
            calls["connect"] = address

        def close(self) -> None:
            calls["closed"] = True

    class FakeContext:
        minimum_version = None

        def wrap_socket(self, sock, server_hostname):
            calls["server_hostname"] = server_hostname
            return "tls-stream"

    monkeypatch.setattr(pt.socket, "socket", FakeRawSocket)
    monkeypatch.setattr(pt, "_tls_context", lambda: FakeContext())

    stream = pt._open_tls_stream("8.8.8.8", "fcm.googleapis.com", 5.0)

    assert stream == "tls-stream"
    assert calls["connect"] == ("8.8.8.8", 443)
    assert calls["server_hostname"] == "fcm.googleapis.com"
    assert calls["family"] == socket.AF_INET


def test_environment_proxies_are_not_used_by_default_socket_path(monkeypatch) -> None:
    """With a proxy variable set, the real default path still connects to the IP."""
    monkeypatch.setenv("HTTPS_PROXY", "http://proxy.example:3128")
    monkeypatch.setenv("https_proxy", "http://proxy.example:3128")
    events: list[tuple] = []
    stream = FakeStream()

    class RecordingSocket:
        def __init__(self, family, kind) -> None:
            events.append(("socket", family))

        def settimeout(self, value) -> None:
            pass

        def connect(self, address) -> None:
            events.append(("connect", address))

        def close(self) -> None:
            events.append(("raw-close",))

    class RecordingContext:
        minimum_version = None

        def wrap_socket(self, sock, server_hostname):
            events.append(("wrap", server_hostname))
            return stream

    monkeypatch.setattr(pt.socket, "socket", RecordingSocket)
    monkeypatch.setattr(pt, "_tls_context", lambda: RecordingContext())
    sender = PushSender(CONFIG, resolve_host=lambda host, timeout: [PUBLIC_IP])

    outcome = _run(sender)

    assert outcome.kind is PushOutcomeKind.ACCEPTED
    assert ("connect", (PUBLIC_IP, 443)) in events
    assert ("wrap", "fcm.googleapis.com") in events
    assert not any(event[0] == "connect" and "proxy" in str(event) for event in events)
    assert _sent_headers(stream)["host"] == "fcm.googleapis.com"
    assert stream.closed is True


def test_default_tls_context_verifies_certificates_and_requires_tls12() -> None:
    context = pt._tls_context()

    assert context.verify_mode == ssl.CERT_REQUIRED
    assert context.check_hostname is True
    assert context.minimum_version == ssl.TLSVersion.TLSv1_2


def test_default_tls_context_never_writes_a_keylog_file(monkeypatch, tmp_path) -> None:
    keylog = tmp_path / "keys.log"
    monkeypatch.setenv("SSLKEYLOGFILE", str(keylog))

    context = pt._tls_context()

    assert context.keylog_filename is None
    assert not keylog.exists()


def _self_signed_pair(directory: Path, host: str) -> tuple[Path, Path, str]:
    """Temporary self-signed certificate for `host`, returned as paths and PEM."""
    key = ec.generate_private_key(ec.SECP256R1())
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, host)])
    issued = datetime.now(UTC)
    certificate = (
        x509.CertificateBuilder()
        .subject_name(name)
        .issuer_name(name)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(issued - timedelta(hours=1))
        .not_valid_after(issued + timedelta(days=1))
        .add_extension(x509.SubjectAlternativeName([x509.DNSName(host)]), False)
        .add_extension(x509.BasicConstraints(ca=True, path_length=None), True)
        .sign(key, hashes.SHA256())
    )
    cert_path = directory / "cert.pem"
    key_path = directory / "key.pem"
    cert_pem = certificate.public_bytes(serialization.Encoding.PEM).decode("ascii")
    cert_path.write_text(cert_pem, encoding="ascii")
    key_path.write_bytes(
        key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.PKCS8,
            serialization.NoEncryption(),
        )
    )
    return cert_path, key_path, cert_pem


def _drive_handshake(client, client_in, client_out, server, server_in, server_out):
    """Pump bytes between two in-memory TLS endpoints until both finish."""
    client_done = server_done = False
    for _ in range(50):
        if not client_done:
            try:
                client.do_handshake()
                client_done = True
            except ssl.SSLWantReadError:
                pass
        server_in.write(client_out.read())
        if not server_done:
            try:
                server.do_handshake()
                server_done = True
            except ssl.SSLWantReadError:
                pass
        client_in.write(server_out.read())
        if client_done and server_done:
            return
    raise AssertionError("handshake did not finish")


def _memory_handshake(tmp_path: Path, cert_host: str, client_host: str) -> list[str]:
    """Client uses the default verifying context; returns the SNI names the server saw."""
    cert_path, key_path, cert_pem = _self_signed_pair(tmp_path, cert_host)
    server_context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    server_context.load_cert_chain(cert_path, key_path)
    seen_names: list[str] = []
    server_context.sni_callback = lambda sock, name, context: seen_names.append(name)
    client_context = pt._tls_context()
    # Trust only the temporary certificate, on top of the verifying defaults.
    client_context.load_verify_locations(cadata=cert_pem)

    client_in, client_out = ssl.MemoryBIO(), ssl.MemoryBIO()
    server_in, server_out = ssl.MemoryBIO(), ssl.MemoryBIO()
    client = client_context.wrap_bio(client_in, client_out, server_hostname=client_host)
    server = server_context.wrap_bio(server_in, server_out, server_side=True)
    _drive_handshake(client, client_in, client_out, server, server_in, server_out)
    return seen_names


def test_memory_tls_handshake_accepts_matching_name_with_sni(tmp_path) -> None:
    host = "updates.push.services.mozilla.com"

    seen_names = _memory_handshake(tmp_path, cert_host=host, client_host=host)

    assert seen_names == [host]


def test_memory_tls_handshake_rejects_a_certificate_for_another_name(tmp_path) -> None:
    with pytest.raises(ssl.SSLCertVerificationError):
        _memory_handshake(
            tmp_path,
            cert_host="other.example.org",
            client_host="fcm.googleapis.com",
        )


def test_certificate_mismatch_stops_without_trying_other_addresses() -> None:
    attempts: list[str] = []

    def mismatched_opener(address: str, host: str, timeout: float) -> FakeStream:
        attempts.append(address)
        raise ssl.SSLCertVerificationError("hostname mismatch")

    sender = PushSender(
        CONFIG,
        resolve_host=lambda host, timeout: [PUBLIC_IP, "1.1.1.1"],
        open_stream=mismatched_opener,
    )
    outcome = _run(sender)

    assert outcome.kind is PushOutcomeKind.ENDPOINT_REJECTED
    assert attempts == [PUBLIC_IP]


def test_connect_failure_moves_to_next_validated_address_without_writing() -> None:
    network = FakeNetwork(answers=[PUBLIC_IP, "1.1.1.1"], refuse={PUBLIC_IP})
    outcome = _send(network)

    assert outcome.kind is PushOutcomeKind.ACCEPTED
    assert [address for address, _, _ in network.connects] == [PUBLIC_IP, "1.1.1.1"]
    assert len(network.streams) == 1


def test_all_connects_failing_is_retry_without_any_write() -> None:
    network = FakeNetwork(answers=[PUBLIC_IP], refuse={PUBLIC_IP})
    outcome = _send(network)

    assert outcome.kind is PushOutcomeKind.RETRY_LATER
    assert network.streams == []


def test_dns_failure_is_retry_without_connecting() -> None:
    def failing_resolver(host: str, timeout: float) -> list[str]:
        raise socket.gaierror("no such host")

    sender = PushSender(CONFIG, resolve_host=failing_resolver, open_stream=None)
    outcome = _run(sender)

    assert outcome.kind is PushOutcomeKind.RETRY_LATER


def test_redirect_response_is_refused_not_followed() -> None:
    network = FakeNetwork(
        response=b"HTTP/1.1 301 Moved\r\nLocation: https://10.0.0.1/x\r\n\r\n"
    )
    outcome = _send(network)

    assert outcome.kind is PushOutcomeKind.PERMANENT_FAILURE
    assert outcome.http_status == 301
    assert len(network.connects) == 1


# --- Close errors never replace a decided outcome ---------------------------


class CloseFailingStream(FakeStream):
    def close(self) -> None:
        raise OSError("close failed")


@pytest.mark.parametrize(
    ("response", "expires_at", "expected"),
    [
        (b"HTTP/1.1 201 Created\r\n\r\n", NOW + timedelta(hours=1), "accepted"),
        (b"", NOW + timedelta(hours=1), "ambiguous"),
        (b"HTTP/1.1 201 Created\r\n\r\n", NOW + timedelta(seconds=60), "expired"),
    ],
)
def test_close_error_does_not_replace_the_outcome(
    response: bytes, expires_at: datetime, expected: str
) -> None:
    clock = FakeClock()

    def slow_open(address: str, host: str, timeout: float) -> FakeStream:
        clock.advance(120 if expected == "expired" else 0)
        return CloseFailingStream(response)

    sender = PushSender(
        CONFIG,
        resolve_host=lambda host, timeout: [PUBLIC_IP],
        open_stream=slow_open,
        clock=clock,
    )

    outcome = _run(sender, expires_at=expires_at)

    assert outcome.kind is PushOutcomeKind(expected)


# --- Response classification and bounded diagnostics ------------------------


def _response(status_line: bytes, extra: bytes = b"") -> bytes:
    """A complete response head. `extra` holds whole CRLF-terminated headers."""
    return status_line + b"\r\n" + extra + b"\r\n"


def _retry_after_response(value: bytes) -> bytes:
    return _response(b"HTTP/1.1 429 Too Many", b"Retry-After: " + value + b"\r\n")


def test_2xx_is_accepted_and_not_delivery() -> None:
    outcome = _send(FakeNetwork(response=_response(b"HTTP/1.1 201 Created")))

    assert outcome.kind is PushOutcomeKind.ACCEPTED
    assert outcome.http_status == 201
    assert "delivered" not in outcome.diagnostic


def test_interim_100_is_skipped_before_the_final_status() -> None:
    response = b"HTTP/1.1 100 Continue\r\n\r\n" + _response(b"HTTP/1.1 201 Created")
    outcome = _send(FakeNetwork(response=response))

    assert outcome.kind is PushOutcomeKind.ACCEPTED
    assert outcome.http_status == 201


def test_too_many_interim_responses_is_ambiguous() -> None:
    outcome = _send(FakeNetwork(response=b"HTTP/1.1 100 Continue\r\n\r\n" * 5))

    assert outcome.kind is PushOutcomeKind.AMBIGUOUS


@pytest.mark.parametrize(
    "response",
    [
        b"HTTP/1.1 600 Odd\r\n\r\n",
        b"HTTP/1.1 099 Odd\r\n\r\n",
        b"HTTP/1.1 201 Created\r\nno colon here\r\n\r\n",
        b"HTTP/1.1 201 Created\nX: y\r\n\r\n",
    ],
)
def test_malformed_or_out_of_range_head_is_ambiguous(response: bytes) -> None:
    outcome = _send(FakeNetwork(response=response))

    assert outcome.kind is PushOutcomeKind.AMBIGUOUS


def test_429_with_seconds_retry_after() -> None:
    outcome = _send(FakeNetwork(response=_retry_after_response(b"120")))

    assert outcome.kind is PushOutcomeKind.RETRY_LATER
    assert outcome.http_status == 429
    assert outcome.retry_after_seconds == 120


def test_429_with_http_date_retry_after_is_relative_to_now() -> None:
    when = NOW + timedelta(seconds=300)
    retry = format_datetime(when, usegmt=True).encode("ascii")
    outcome = _send(FakeNetwork(response=_retry_after_response(retry)))

    assert outcome.kind is PushOutcomeKind.RETRY_LATER
    assert outcome.retry_after_seconds == 300


def test_retry_after_http_date_is_relative_to_the_effective_time() -> None:
    clock = FakeClock()

    def slow_resolve(host: str, timeout: float) -> list[str]:
        clock.advance(10)
        return [PUBLIC_IP]

    retry = format_datetime(NOW + timedelta(seconds=300), usegmt=True).encode("ascii")
    network = FakeNetwork(response=_retry_after_response(retry))
    sender = PushSender(
        CONFIG,
        resolve_host=slow_resolve,
        open_stream=network.open,
        clock=clock,
    )

    outcome = _run(sender)

    assert outcome.retry_after_seconds == 290


def test_past_http_date_retry_after_clamps_to_zero() -> None:
    when = NOW - timedelta(seconds=300)
    retry = format_datetime(when, usegmt=True).encode("ascii")
    outcome = _send(FakeNetwork(response=_retry_after_response(retry)))

    assert outcome.retry_after_seconds == 0


@pytest.mark.parametrize(
    "value",
    [b"soon", b"-5", b"99999999999999999999", b"Tue, 99 Nov 2026 99:99:99 GMT"],
)
def test_malformed_retry_after_is_ignored(value: bytes) -> None:
    outcome = _send(FakeNetwork(response=_retry_after_response(value)))

    assert outcome.kind is PushOutcomeKind.RETRY_LATER
    assert outcome.retry_after_seconds is None


@pytest.mark.parametrize("status", [500, 502, 503, 504])
def test_5xx_is_retry_later(status: int) -> None:
    outcome = _send(FakeNetwork(response=_response(f"HTTP/1.1 {status} X".encode())))

    assert outcome.kind is PushOutcomeKind.RETRY_LATER
    assert outcome.http_status == status


@pytest.mark.parametrize("status", [404, 410])
def test_404_and_410_mark_endpoint_gone(status: int) -> None:
    outcome = _send(FakeNetwork(response=_response(f"HTTP/1.1 {status} X".encode())))

    assert outcome.kind is PushOutcomeKind.ENDPOINT_GONE
    assert outcome.http_status == status


@pytest.mark.parametrize("status", [401, 403])
def test_auth_failures_pause_configuration(status: int) -> None:
    outcome = _send(FakeNetwork(response=_response(f"HTTP/1.1 {status} X".encode())))

    assert outcome.kind is PushOutcomeKind.CONFIGURATION_PAUSE


def test_other_client_error_is_permanent_failure() -> None:
    outcome = _send(FakeNetwork(response=_response(b"HTTP/1.1 400 Bad Request")))

    assert outcome.kind is PushOutcomeKind.PERMANENT_FAILURE


def test_timeout_after_write_is_ambiguous() -> None:
    class SilentStream(FakeStream):
        def recv(self, bufsize: int, /) -> bytes:
            raise TimeoutError("read timed out")

    def silent_open(address: str, host: str, timeout: float) -> SilentStream:
        return SilentStream()

    sender = PushSender(
        CONFIG,
        resolve_host=lambda host, timeout: [PUBLIC_IP],
        open_stream=silent_open,
    )
    outcome = _run(sender)

    assert outcome.kind is PushOutcomeKind.AMBIGUOUS


def test_connection_closed_before_head_is_ambiguous() -> None:
    outcome = _send(FakeNetwork(response=b""))

    assert outcome.kind is PushOutcomeKind.AMBIGUOUS


def test_oversized_response_head_is_ambiguous_and_bounded() -> None:
    huge = b"HTTP/1.1 200 OK\r\n" + b"X-Pad: " + b"a" * 20000
    outcome = _send(FakeNetwork(response=huge))

    assert outcome.kind is PushOutcomeKind.AMBIGUOUS


def test_response_body_and_secrets_are_not_in_diagnostics() -> None:
    secret_body = b"secret-token-value-123"
    network = FakeNetwork(
        response=_response(b"HTTP/1.1 500 Oops", b"Content-Length: 22\r\n")
        + secret_body
    )
    outcome = _send(network)
    text = repr(outcome) + outcome.diagnostic

    assert secret_body.decode() not in text
    assert TEST_VAPID_KEY not in text
    assert FCM_ENDPOINT not in text


def test_socket_is_closed_after_every_exchange() -> None:
    network = FakeNetwork()
    _send(network)

    assert network.streams[0].closed is True


def test_read_timeout_is_applied_to_the_stream() -> None:
    network = FakeNetwork()
    sender = _sender(network, read_timeout=7.5)
    _run(sender)

    assert network.streams[0].timeout == 7.5


def test_request_sends_connection_close_and_one_connect() -> None:
    network = FakeNetwork()
    _send(network)

    assert len(network.connects) == 1
    assert _sent_headers(network.streams[0])["connection"] == "close"


def test_repr_and_errors_never_expose_secrets_for_invalid_keys() -> None:
    bad_key = TEST_VAPID_KEY[:-1] + "!"
    with pytest.raises(PushConfigError) as info:
        PushConfig(bad_key, "mailto:ops@example.com", "https://a.example")
    assert TEST_VAPID_KEY not in str(info.value)
    _assert_no_leak(info.value, bad_key)

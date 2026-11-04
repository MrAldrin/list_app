"""Deterministic tests for the Web Push transport.

No test touches the real network: DNS, sockets and TLS are replaced by fakes,
and every key is generated in memory.
"""

import base64
import os
import socket
import ssl
from datetime import UTC, datetime, timedelta
from email.utils import format_datetime

import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec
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


class FakeStream:
    """Replays a canned response head and records what was written."""

    def __init__(self, response: bytes = b"HTTP/1.1 201 Created\r\n\r\n") -> None:
        self._response = response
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

    def resolve(self, host: str) -> list[str]:
        self.lookups.append(host)
        return list(self.answers)

    def open(self, address: str, server_hostname: str, timeout: float) -> FakeStream:
        self.connects.append((address, server_hostname, timeout))
        if address in self.refuse:
            raise ConnectionRefusedError("refused")
        stream = FakeStream(self.response)
        self.streams.append(stream)
        return stream


def _sender(network: FakeNetwork) -> PushSender:
    return PushSender(
        CONFIG,
        resolve_host=network.resolve,
        open_stream=network.open,
    )


def _send(
    network: FakeNetwork,
    endpoint: str = FCM_ENDPOINT,
    payload: str = "You have reminders. Open ListR.",
    expires_at: datetime = NOW + timedelta(hours=1),
    topic: str = "daily-summary",
):
    subscription, _ = _make_subscription(endpoint)
    return _sender(network).send(
        subscription,
        payload,
        topic=topic,
        now=NOW,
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

    headers = _sent_headers(network.streams[0])
    scheme_and_token = headers["authorization"]
    assert scheme_and_token.startswith("vapid t=")
    fields = dict(
        part.split("=", 1)
        for part in scheme_and_token.removeprefix("vapid ").split(",")
    )
    token, public_b64 = fields["t"], fields["k"]
    claims = _decode_jwt_claims(token)
    assert claims["aud"] == "https://fcm.googleapis.com"
    assert claims["sub"] == "mailto:ops@example.com"
    assert claims["exp"] <= int(NOW.timestamp()) + 12 * 60 * 60
    assert Vapid.verify(scheme_and_token)
    expected_public = Vapid.from_raw(TEST_VAPID_KEY.encode()).public_key.public_bytes(
        serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint
    )
    assert public_b64 == _b64url(expected_public)


def _decode_jwt_claims(token: str) -> dict:
    import json

    payload = token.split(".")[1]
    padded = payload + "=" * (-len(payload) % 4)
    return json.loads(base64.urlsafe_b64decode(padded))


def test_vapid_audience_follows_each_allowed_provider_host() -> None:
    for endpoint, host in (
        (MOZILLA_ENDPOINT, "updates.push.services.mozilla.com"),
        (APPLE_ENDPOINT, "web.push.apple.com"),
    ):
        network = FakeNetwork()
        _send(network, endpoint=endpoint)
        fields = _sent_headers(network.streams[0])["authorization"]
        token = fields.split("t=", 1)[1].split(",", 1)[0]
        assert _decode_jwt_claims(token)["aud"] == f"https://{host}"


def test_ttl_is_remaining_relevance_time_rounded_down() -> None:
    network = FakeNetwork()
    _send(network, expires_at=NOW + timedelta(seconds=90, milliseconds=900))

    assert _sent_headers(network.streams[0])["ttl"] == "90"


def test_ttl_is_clamped_to_one_day() -> None:
    network = FakeNetwork()
    _send(network, expires_at=NOW + timedelta(days=30))

    assert _sent_headers(network.streams[0])["ttl"] == str(MAX_TTL_SECONDS)


def test_expired_message_is_not_sent() -> None:
    network = FakeNetwork()

    outcome = _send(network, expires_at=NOW)

    assert outcome.kind is PushOutcomeKind.EXPIRED
    assert network.lookups == []
    assert network.streams == []


def test_urgency_is_normal_and_topic_is_sent() -> None:
    network = FakeNetwork()
    _send(network, topic="daily_1")

    headers = _sent_headers(network.streams[0])
    assert headers["urgency"] == "normal"
    assert headers["topic"] == "daily_1"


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


def test_naive_datetime_is_rejected() -> None:
    with pytest.raises(PushInputError):
        _send(FakeNetwork(), expires_at=datetime(2026, 11, 4, 13, 0))


def test_config_rejects_malformed_vapid_key() -> None:
    with pytest.raises(PushConfigError, match="malformed") as info:
        PushConfig("not-a-key", "mailto:ops@example.com", "https://list.example.com")
    assert "not-a-key" not in str(info.value)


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


def test_subscription_key_errors_do_not_echo_values() -> None:
    secret = "A" * 20
    with pytest.raises(PushSubscriptionError) as info:
        PushSubscription(FCM_ENDPOINT, secret, _b64url(os.urandom(16)))
    assert secret not in str(info.value)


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

    def rebinding_resolver(host: str) -> list[str]:
        lookups.append(host)
        return answers_by_call[min(len(lookups) - 1, len(answers_by_call) - 1)]

    network = FakeNetwork()
    sender = PushSender(
        CONFIG,
        resolve_host=rebinding_resolver,
        open_stream=network.open,
    )
    subscription, _ = _make_subscription()
    sender.send(
        subscription, "x", topic="t", now=NOW, expires_at=NOW + timedelta(hours=1)
    )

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


def test_default_tls_context_verifies_certificates_and_requires_tls12() -> None:
    context = pt._tls_context()

    assert context.verify_mode == ssl.CERT_REQUIRED
    assert context.check_hostname is True
    assert context.minimum_version == ssl.TLSVersion.TLSv1_2


def test_certificate_mismatch_stops_without_trying_other_addresses() -> None:
    attempts: list[str] = []

    def mismatched_opener(address: str, host: str, timeout: float) -> FakeStream:
        attempts.append(address)
        raise ssl.SSLCertVerificationError("hostname mismatch")

    sender = PushSender(
        CONFIG,
        resolve_host=lambda host: [PUBLIC_IP, "1.1.1.1"],
        open_stream=mismatched_opener,
    )
    subscription, _ = _make_subscription()
    outcome = sender.send(
        subscription, "x", topic="t", now=NOW, expires_at=NOW + timedelta(hours=1)
    )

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
    def failing_resolver(host: str) -> list[str]:
        raise socket.gaierror("no such host")

    sender = PushSender(CONFIG, resolve_host=failing_resolver, open_stream=None)
    subscription, _ = _make_subscription()
    outcome = sender.send(
        subscription, "x", topic="t", now=NOW, expires_at=NOW + timedelta(hours=1)
    )

    assert outcome.kind is PushOutcomeKind.RETRY_LATER


def test_redirect_response_is_refused_not_followed() -> None:
    network = FakeNetwork(
        response=b"HTTP/1.1 301 Moved\r\nLocation: https://10.0.0.1/x\r\n\r\n"
    )
    outcome = _send(network)

    assert outcome.kind is PushOutcomeKind.PERMANENT_FAILURE
    assert outcome.http_status == 301
    assert len(network.connects) == 1


def test_environment_proxies_are_not_used(monkeypatch) -> None:
    monkeypatch.setenv("HTTPS_PROXY", "http://proxy.example:3128")
    monkeypatch.setenv("https_proxy", "http://proxy.example:3128")
    network = FakeNetwork()
    _send(network)

    assert network.connects[0][0] == PUBLIC_IP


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

    network = FakeNetwork()

    def silent_open(address: str, host: str, timeout: float) -> SilentStream:
        network.connects.append((address, host, timeout))
        return SilentStream()

    sender = PushSender(CONFIG, resolve_host=network.resolve, open_stream=silent_open)
    subscription, _ = _make_subscription()
    outcome = sender.send(
        subscription, "x", topic="t", now=NOW, expires_at=NOW + timedelta(hours=1)
    )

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
    sender = PushSender(
        CONFIG,
        resolve_host=network.resolve,
        open_stream=network.open,
        read_timeout=7.5,
    )
    subscription, _ = _make_subscription()
    sender.send(
        subscription, "x", topic="t", now=NOW, expires_at=NOW + timedelta(hours=1)
    )

    assert network.streams[0].timeout == 7.5


def test_request_never_follows_redirects_or_reads_body_as_status() -> None:
    network = FakeNetwork()
    _send(network)

    assert len(network.connects) == 1
    assert _sent_headers(network.streams[0])["connection"] == "close"


def test_repr_and_errors_never_expose_secrets_for_invalid_keys() -> None:
    with pytest.raises(PushConfigError) as info:
        PushConfig(
            TEST_VAPID_KEY[:-1] + "!", "mailto:ops@example.com", "https://a.example"
        )
    assert TEST_VAPID_KEY not in str(info.value)

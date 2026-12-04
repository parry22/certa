"""Webhook signature checks.

WeaveOS signs each delivery:

    WeaveOS-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">

with one v1 per active secret (two for 24 hours after a rotation). Check the raw body as
received, before any JSON parsing, and refuse anything older than 5 minutes.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import time
from collections.abc import Sequence

from .models import Event

SIGNATURE_HEADER = "WeaveOS-Signature"
SIGNATURE_TOLERANCE_SECONDS = 300


def verify_webhook(
    raw_body: str | bytes,
    header: str | None,
    secret: str | Sequence[str],
    *,
    tolerance_seconds: int = SIGNATURE_TOLERANCE_SECONDS,
    now: float | None = None,
) -> bool:
    """True when header is a fresh signature of raw_body by secret (or any of secret's entries)."""
    if not header:
        return False
    try:
        body = raw_body if isinstance(raw_body, bytes) else raw_body.encode()
    except UnicodeError:
        return False
    parts = [p.split("=", 1) for p in header.split(",") if "=" in p]
    ts = [v.strip() for k, v in parts if k.strip() == "t"]
    if not ts or not (ts[0].isascii() and ts[0].isdigit()):
        return False
    t = int(ts[0])
    if abs((time.time() if now is None else now) - t) > tolerance_seconds:
        return False
    given = [v.strip() for k, v in parts if k.strip() == "v1"]
    secrets = [secret] if isinstance(secret, str) else list(secret)
    for s in secrets:
        want = hmac.new(s.encode(), f"{t}.".encode() + body, hashlib.sha256).hexdigest().encode()
        if any(_equal(g, want) for g in given):
            return True
    return False


def _equal(given: str, want: bytes) -> bool:
    # compare_digest refuses non-ASCII str, so compare bytes; anything unencodable is a mismatch.
    try:
        return hmac.compare_digest(given.encode(), want)
    except UnicodeError:
        return False


def construct_event(
    raw_body: str | bytes,
    header: str | None,
    secret: str | Sequence[str],
    *,
    tolerance_seconds: int = SIGNATURE_TOLERANCE_SECONDS,
    now: float | None = None,
) -> Event:
    """Verify, then parse. Raises ValueError when the signature does not check out."""
    if not verify_webhook(raw_body, header, secret, tolerance_seconds=tolerance_seconds, now=now):
        raise ValueError("WeaveOS webhook signature check failed: refuse this request (400).")
    return json.loads(raw_body)

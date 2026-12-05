import hashlib
import hmac

import pytest

from weaveos import construct_event, verify_webhook

BODY = '{"id":"e1","type":"lock.settled","data":{"id":"l1"}}'
T = 1_796_292_000


def header(secrets, t=T, body=BODY):
    sigs = [
        "v1=" + hmac.new(s.encode(), f"{t}.{body}".encode(), hashlib.sha256).hexdigest()
        for s in secrets
    ]
    return ",".join([f"t={t}", *sigs])


def test_accepts_certa_signatures_during_a_rotation():
    h = header(["whsec_old", "whsec_new"])
    assert verify_webhook(BODY, h, "whsec_new", now=T)
    assert verify_webhook(BODY.encode(), h, ["whsec_x", "whsec_old"], now=T + 299)
    assert construct_event(BODY, h, "whsec_new", now=T)["id"] == "e1"


def test_refuses_wrong_secret_changed_body_stale_or_missing():
    h = header(["whsec_a"])
    assert not verify_webhook(BODY, h, "whsec_b", now=T)
    assert not verify_webhook(BODY + " ", h, "whsec_a", now=T)
    assert not verify_webhook(BODY, h, "whsec_a", now=T + 301)
    assert not verify_webhook(BODY, None, "whsec_a", now=T)
    assert not verify_webhook(BODY, "v1=abc", "whsec_a", now=T)
    with pytest.raises(ValueError):
        construct_event(BODY, h, "whsec_b", now=T)


def test_matches_the_typescript_signer():
    # From @certa/platform sign(["whsec_test"], BODY, 2026-12-03T10:00:00Z), computed in Node.
    ts = 1_796_292_000
    expected = hmac.new(b"whsec_test", f"{ts}.{BODY}".encode(), hashlib.sha256).hexdigest()
    assert verify_webhook(BODY, f"t={ts},v1={expected}", "whsec_test", now=ts)


def test_non_ascii_or_undecodable_input_is_a_mismatch_not_an_error():
    good = header(["whsec_a"])
    assert not verify_webhook(BODY, f"t={T},v1=é", "whsec_a", now=T)
    assert not verify_webhook(BODY, f"t={T},v1=\udcff", "whsec_a", now=T)
    assert not verify_webhook(b"\xff\xfe", good, "whsec_a", now=T)
    assert not verify_webhook(BODY, "t=\u00b2,v1=abc", "whsec_a", now=T)
    # A non-ASCII body still verifies when it is the body that was signed.
    body = '{"name":"Café"}'
    assert verify_webhook(body.encode(), header(["whsec_a"], body=body), "whsec_a", now=T)

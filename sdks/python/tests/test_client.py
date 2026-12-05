import json

import httpx
import pytest

from weaveos import WeaveOS, WeaveOSError


def make(answers, calls):
    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        a = answers.pop(0)
        if isinstance(a, Exception):
            raise a
        return a

    return WeaveOS(
        "sk_test_x",
        base_url="http://api.test/",
        http_client=httpx.Client(transport=httpx.MockTransport(handler)),
    )


def err(status, code, headers=None):
    body = {
        "code": code,
        "message": f"{code}!",
        "field": None,
        "docsUrl": "d",
        "requestId": "req_1",
    }
    return httpx.Response(status, json=body, headers=headers or {})


def test_post_sends_key_body_and_idempotency_key():
    calls = []
    weaveos = make([httpx.Response(201, json={"id": "q1"})], calls)
    q = weaveos.quotes.create(
        pair="USDC/EURC",
        side="sell_base",
        usdcNotional="10000000",
        tenorSeconds=3600,
        customerId="c",
    )
    assert q["id"] == "q1"
    r = calls[0]
    assert str(r.url) == "http://api.test/v1/quotes"
    assert r.headers["authorization"] == "Bearer sk_test_x"
    assert len(r.headers["idempotency-key"]) == 36
    assert json.loads(r.content)["usdcNotional"] == "10000000"


def test_retries_network_and_5xx_with_one_idempotency_key(monkeypatch):
    monkeypatch.setattr("time.sleep", lambda s: None)
    calls = []
    weaveos = make(
        [
            httpx.ConnectError("down"),
            err(503, "UNAVAILABLE"),
            httpx.Response(201, json={"id": "l1"}),
        ],
        calls,
    )
    assert weaveos.locks.create("q1")["id"] == "l1"
    assert len(calls) == 3
    assert len({c.headers["idempotency-key"] for c in calls}) == 1


def test_honours_retry_after(monkeypatch):
    slept = []
    monkeypatch.setattr("time.sleep", slept.append)
    calls = []
    page = {"data": [], "hasMore": False, "nextCursor": None}
    weaveos = make(
        [err(429, "RATE_LIMITED", {"retry-after": "3"}), httpx.Response(200, json=page)], calls
    )
    weaveos.customers.list()
    assert slept == [3.0]


def test_long_retry_after_is_raised_not_slept(monkeypatch):
    slept = []
    monkeypatch.setattr("time.sleep", slept.append)
    calls = []
    weaveos = make([err(429, "RATE_LIMITED", {"retry-after": "86000"})], calls)
    with pytest.raises(WeaveOSError) as e:
        weaveos.sandbox.faucet("c1")
    assert e.value.code == "RATE_LIMITED"
    assert slept == [] and len(calls) == 1


def test_refusals_are_raised_not_retried():
    calls = []
    weaveos = make([err(422, "QUOTE_EXPIRED")], calls)
    with pytest.raises(WeaveOSError) as e:
        weaveos.locks.create("q1")
    assert (e.value.status, e.value.code, e.value.request_id) == (422, "QUOTE_EXPIRED", "req_1")
    assert len(calls) == 1


def test_paginate_walks_every_page():
    calls = []
    weaveos = make(
        [
            httpx.Response(
                200, json={"data": [{"id": "a"}, {"id": "b"}], "hasMore": True, "nextCursor": "b"}
            ),
            httpx.Response(200, json={"data": [{"id": "c"}], "hasMore": False, "nextCursor": None}),
        ],
        calls,
    )
    assert [c["id"] for c in weaveos.paginate(weaveos.customers.list, limit=2)] == ["a", "b", "c"]
    assert calls[1].url.params["startingAfter"] == "b"


def test_wait_for_event(monkeypatch):
    monkeypatch.setattr("time.sleep", lambda s: None)
    calls = []
    ev = lambda i, lock: {"id": i, "type": "lock.settled", "data": {"id": lock}}
    weaveos = make(
        [
            httpx.Response(
                200, json={"data": [ev("e1", "other")], "hasMore": False, "nextCursor": None}
            ),
            httpx.Response(
                200, json={"data": [ev("e2", "mine")], "hasMore": False, "nextCursor": None}
            ),
        ],
        calls,
    )
    e = weaveos.events.wait_for("lock.settled", lambda e: e["data"]["id"] == "mine")
    assert e["id"] == "e2"
    assert calls[0].url.params["type"] == "lock.settled"


def test_retries_idempotency_key_in_use_with_the_same_key(monkeypatch):
    monkeypatch.setattr("time.sleep", lambda s: None)
    calls = []
    weaveos = make(
        [err(409, "IDEMPOTENCY_KEY_IN_USE"), httpx.Response(201, json={"id": "l1"})], calls
    )
    assert weaveos.locks.create("q1")["id"] == "l1"
    assert len(calls) == 2
    assert len({c.headers["idempotency-key"] for c in calls}) == 1


def test_other_409s_are_raised_not_retried():
    calls = []
    weaveos = make([err(409, "QUOTE_USED")], calls)
    with pytest.raises(WeaveOSError) as e:
        weaveos.locks.create("q1")
    assert (e.value.status, e.value.code) == (409, "QUOTE_USED")
    assert len(calls) == 1


def replayed(status, body):
    return httpx.Response(status, json=body, headers={"Idempotent-Replayed": "true"})


def test_webhook_create_replayed_without_secret_raises(monkeypatch):
    monkeypatch.setattr("time.sleep", lambda s: None)
    calls = []
    weaveos = make([err(503, "UNAVAILABLE"), replayed(201, {"id": "we_1"})], calls)
    with pytest.raises(WeaveOSError) as e:
        weaveos.webhooks.create("https://example.com/h", ["lock.settled"])
    assert e.value.code == "SECRET_NOT_REPLAYED"
    assert "does not repeat one-time secrets" in e.value.message
    assert "we_1" in e.value.message


def test_rotate_secret_replayed_without_secret_raises():
    weaveos = make([replayed(200, {"id": "we_1"})], [])
    with pytest.raises(WeaveOSError) as e:
        weaveos.webhooks.rotate_secret("we_1")
    assert e.value.code == "SECRET_NOT_REPLAYED"


def test_customer_token_replayed_without_token_raises():
    weaveos = make([replayed(201, {"customerId": "c1", "origin": "https://e.com"})], [])
    with pytest.raises(WeaveOSError) as e:
        weaveos.customer_tokens.create("c1", "https://e.com")
    assert e.value.code == "SECRET_NOT_REPLAYED"


def test_one_time_secrets_are_returned_when_present():
    weaveos = make(
        [
            httpx.Response(201, json={"id": "we_1", "secret": "whsec_a"}),
            replayed(201, {"customerId": "c1", "token": "ct_secret"}),
        ],
        [],
    )
    assert weaveos.webhooks.create("https://e.com/h", ["lock.settled"])["secret"] == "whsec_a"
    assert weaveos.customer_tokens.create("c1", "https://e.com")["token"] == "ct_secret"


def test_lock_reference_max_cost_and_partner_activation():
    calls = []
    weaveos = make(
        [
            httpx.Response(201, json={"id": "l1", "reference": "Payroll Jan 2027"}),
            httpx.Response(200, json={"data": [], "hasMore": False, "nextCursor": None}),
            httpx.Response(200, json={"lockId": "l1", "cost": "1500"}),
            err(422, "PRICE_MOVED"),
            httpx.Response(
                200, json={"partnerId": "0x01", "payout": "0x02", "active": True, "submitted": []}
            ),
        ],
        calls,
    )
    lock = weaveos.locks.create("q1", reference="Payroll Jan 2027")
    assert lock["reference"] == "Payroll Jan 2027"
    assert json.loads(calls[0].content) == {"quoteId": "q1", "reference": "Payroll Jan 2027"}
    weaveos.locks.list(reference="Payroll Jan 2027")
    assert calls[1].url.params["reference"] == "Payroll Jan 2027"
    preview = weaveos.locks.cancel("l1", preview_only=True)
    with pytest.raises(WeaveOSError) as e:
        weaveos.locks.cancel("l1", max_cost=preview["cost"])
    assert e.value.code == "PRICE_MOVED"
    assert json.loads(calls[3].content) == {"maxCost": "1500"}
    activated = weaveos.sandbox.activate_partner(payout="0x02")
    assert activated["active"] is True
    assert str(calls[4].url) == "http://api.test/v1/sandbox/partner/activate"
    assert json.loads(calls[4].content) == {"payout": "0x02"}


def test_hedge_rules_create_run_next_pause_and_archive():
    calls = []
    rule = {"id": "r1", "status": "active"}
    weaveos = make(
        [
            httpx.Response(201, json=rule),
            httpx.Response(200, json={"id": "run1", "outcome": "ok", "lockId": "l1"}),
            httpx.Response(200, json={"data": [], "hasMore": False, "nextCursor": None}),
            httpx.Response(200, json={**rule, "status": "paused"}),
            httpx.Response(200, json={**rule, "status": "archived"}),
        ],
        calls,
    )
    created = weaveos.hedge_rules.create(
        customerId="c1",
        name="Payroll",
        pair="USDC/EURC",
        side="sell_base",
        amount="10000000",
        amountCurrency="EURC",
        hedgeBps=7000,
        cadence={"type": "monthly", "dayOfMonth": 25},
        tenorSeconds=2592000,
    )
    assert created["id"] == "r1"
    assert str(calls[0].url) == "http://api.test/v1/hedge-rules"
    assert json.loads(calls[0].content)["hedgeBps"] == 7000
    assert calls[0].headers["Idempotency-Key"]
    run = weaveos.sandbox.run_hedge_rule_next("r1")
    assert run["outcome"] == "ok"
    assert str(calls[1].url) == "http://api.test/v1/sandbox/hedge-rules/r1/run-next"
    weaveos.hedge_rules.runs("r1", limit=5)
    assert calls[2].url.path == "/v1/hedge-rules/r1/runs"
    assert calls[2].url.params["limit"] == "5"
    assert weaveos.hedge_rules.pause("r1")["status"] == "paused"
    assert json.loads(calls[3].content) == {"status": "paused"}
    assert weaveos.hedge_rules.archive("r1")["status"] == "archived"
    assert calls[4].method == "DELETE"


def test_sign_in_with_google_returns_the_session_from_set_cookie():
    calls = []
    me = {"id": "u1", "email": "a@example.com", "platformAdmin": False, "organisations": []}
    answers = [
        httpx.Response(
            201,
            json=me,
            headers={"set-cookie": "weaveos_session=abc123; Path=/; HttpOnly; SameSite=Lax"},
        ),
        httpx.Response(201, json=me, headers={"idempotent-replayed": "true"}),
        err(401, "UNAUTHORIZED"),
    ]

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        return answers.pop(0)

    http = httpx.Client(transport=httpx.MockTransport(handler))
    r = WeaveOS.sign_in_with_google(
        "http://api.test/", "h.p.s", forwarded_for="203.0.113.7", http_client=http
    )
    assert r == {"me": me, "session_token": "abc123"}
    assert str(calls[0].url) == "http://api.test/v1/auth/google"
    assert json.loads(calls[0].content) == {"idToken": "h.p.s"}
    assert calls[0].headers["x-forwarded-for"] == "203.0.113.7"
    assert len(calls[0].headers["idempotency-key"]) == 36
    with pytest.raises(WeaveOSError) as replayed:
        WeaveOS.sign_in_with_google("http://api.test", "h.p.s", http_client=http)
    assert replayed.value.code == "SECRET_NOT_REPLAYED"
    with pytest.raises(WeaveOSError) as refused:
        WeaveOS.sign_in_with_google("http://api.test", "h.p.s", http_client=http)
    assert refused.value.code == "UNAUTHORIZED"


def test_session_client_sends_the_cookie_and_organisation():
    calls = []
    key = {"id": "k1", "name": "server", "prefix": "sk_test_abcd", "mode": "test"}
    answers = [
        httpx.Response(201, json={**key, "secret": "sk_test_secret"}),
        httpx.Response(201, json=key, headers={"idempotent-replayed": "true"}),
        httpx.Response(200, json={"data": [key]}),
        httpx.Response(200, json={"signedOut": True}),
    ]

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        return answers.pop(0)

    weaveos = WeaveOS(
        session_token="tok en",
        organisation="org-1",
        base_url="http://api.test",
        http_client=httpx.Client(transport=httpx.MockTransport(handler)),
    )
    assert weaveos.api_keys.create("server", ["read"])["secret"] == "sk_test_secret"
    assert calls[0].headers["cookie"] == "weaveos_session=tok%20en"
    assert calls[0].headers["weaveos-organisation"] == "org-1"
    assert "authorization" not in calls[0].headers
    with pytest.raises(WeaveOSError) as replayed:
        weaveos.api_keys.create("server", ["read"])
    assert replayed.value.code == "SECRET_NOT_REPLAYED"
    assert weaveos.api_keys.list()["data"][0]["id"] == "k1"
    assert weaveos.account.sign_out() == {"signedOut": True}
    assert calls[3].method == "DELETE"
    with pytest.raises(ValueError, match="not both"):
        WeaveOS("sk_test_x", session_token="t")
    with pytest.raises(ValueError, match="api_key"):
        WeaveOS()


def test_on_behalf_of_header_only_when_given():
    calls = []
    weaveos = make([httpx.Response(200, json={"data": []}), httpx.Response(200, json={})], calls)
    weaveos.request("GET", "/v1/customers", on_behalf_of="org_123")
    weaveos.request("GET", "/v1/limits")
    assert calls[0].headers["weaveos-on-behalf-of"] == "org_123"
    assert "weaveos-on-behalf-of" not in calls[1].headers


def test_window_lock_drawdowns_and_time_travel():
    calls = []
    page = {"data": [{"id": "d1", "seq": 1}], "hasMore": False, "nextCursor": None}
    weaveos = make(
        [
            httpx.Response(200, json={"id": "l1", "window": {"windowStart": "t"}}),
            httpx.Response(200, json={"lockId": "l1", "usdcAmount": "250000000"}),
            httpx.Response(200, json=page),
        ],
        calls,
    )
    weaveos.sandbox.advance("l1", "window_start")
    assert json.loads(calls[0].content) == {"to": "window_start"}
    d = weaveos.locks.drawdown("l1", "250000000", execution="managed")
    assert d["usdcAmount"] == "250000000"
    assert str(calls[1].url) == "http://api.test/v1/locks/l1/drawdowns"
    assert json.loads(calls[1].content) == {"usdcAmount": "250000000", "execution": "managed"}
    assert calls[1].headers["idempotency-key"]
    assert weaveos.locks.drawdowns("l1", limit=5)["data"][0]["seq"] == 1
    assert calls[2].method == "GET"
    assert calls[2].url.params["limit"] == "5"


def test_delivery_log_reads():
    calls = []
    page = {"data": [], "hasMore": False, "nextCursor": None}
    weaveos = make([httpx.Response(200, json=page), httpx.Response(200, json={"data": []})], calls)
    assert weaveos.webhooks.deliveries("we_1", status="failed", limit=10) == page
    assert weaveos.events.deliveries("ev_1") == {"data": []}
    assert str(calls[0].url) == "http://api.test/v1/webhooks/we_1/deliveries?status=failed&limit=10"
    assert str(calls[1].url) == "http://api.test/v1/events/ev_1/deliveries"

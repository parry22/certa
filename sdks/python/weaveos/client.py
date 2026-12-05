"""The WeaveOS API client (sync, on httpx). One client per API key, or (WeaveOS's own apps, on
their servers) per signed-in session.

- Every POST gets an Idempotency-Key (a fresh UUID unless you pass one), kept across
  retries, so a retried request never does the work twice.
- 429, 5xx, 409 IDEMPOTENCY_KEY_IN_USE and network failures are retried with backoff,
  honouring Retry-After.
- A replayed response that lacks a one-time secret (webhook secret, customer token) is
  raised as SECRET_NOT_REPLAYED rather than returned without it.
- Errors are raised as WeaveOSError with the API's code, message and request id.
"""

from __future__ import annotations

import builtins
import random
import re
import sys
import time
import uuid
from collections.abc import Iterator, Mapping
from typing import Any, Callable, TypedDict, TypeVar, cast
from urllib.parse import quote, unquote

import httpx

if sys.version_info >= (3, 11):
    from typing import Self
else:
    from typing_extensions import Self

from .errors import WeaveOSError
from .models import (
    ApiKey,
    ApiKeyWithSecret,
    Cancellation,
    Customer,
    CustomerToken,
    DrawdownResult,
    Event,
    FaucetGrant,
    HedgeRule,
    HedgeRuleRun,
    Kyb,
    Limits,
    Lock,
    LockWithTransactions,
    Me,
    Organisation,
    Quote,
    Rates,
    SandboxAccount,
    SandboxPartner,
    Scenario,
    SettlementPreview,
    Webhook,
    WebhookDelivery,
    WebhookWithSecret,
)
from .models import (
    EventType as WeaveOSEventType,
)

__all__ = ["DEFAULT_BASE_URL", "GoogleSignIn", "WeaveOS"]

DEFAULT_BASE_URL = "https://api.weaveos.xyz"
T = TypeVar("T")
Page = dict[str, Any]


# Retry-After values above this are raised to the caller instead of slept through.
_MAX_RETRY_AFTER_S = 60
# The session cookie the API sets on sign-in.
_SESSION_COOKIE = "weaveos_session"
_SESSION_RE = re.compile(rf"^{_SESSION_COOKIE}=([^;]*)")


class GoogleSignIn(TypedDict):
    """What WeaveOS.sign_in_with_google returns: the user and the session token."""

    me: Me
    session_token: str


def _backoff(attempt: int) -> float:
    base = min(8.0, 0.5 * 2**attempt)
    return base / 2 + random.random() * base / 2


def _clean(d: Mapping[str, Any]) -> dict[str, Any]:
    return {k: v for k, v in d.items() if v is not None}


def _error_code(res: httpx.Response) -> str | None:
    try:
        b = res.json()
    except ValueError:
        return None
    code = b.get("code") if isinstance(b, dict) else None
    return code if isinstance(code, str) else None


def _require_secret(body: Any, replayed: bool, field: str, what_to_do: str) -> Any:
    """Raise when an idempotent replay comes back without the one-time secret it first carried."""
    if isinstance(body, dict) and isinstance(body.get(field), str):
        return body
    message = (
        "The first response was lost and the API does not repeat one-time secrets, "
        f"so this replay has no {field}. {what_to_do}"
        if replayed
        else f"The response has no {field}."
    )
    raise WeaveOSError(0, "SECRET_NOT_REPLAYED", message)


class _Resource:
    def __init__(self, client: WeaveOS) -> None:
        self._c = client


class Quotes(_Resource):
    def create(self, *, idempotency_key: str | None = None, **body: Any) -> Quote:
        """A firm, signed quote, valid 30 seconds. Fields as in the API (camelCase)."""
        return self._c.request("POST", "/v1/quotes", body=body, idempotency_key=idempotency_key)

    def get(self, quote_id: str) -> Quote:
        return self._c.request("GET", f"/v1/quotes/{quote_id}")


class Locks(_Resource):
    def create(
        self,
        quote_id: str,
        *,
        execution: str | None = None,
        reference: str | None = None,
        idempotency_key: str | None = None,
    ) -> LockWithTransactions:
        """Accept a quote. execution="managed" signs with the customer's sandbox wallet;
        reference is your own label for the lock (1-100 characters, never on-chain)."""
        body = _clean({"quoteId": quote_id, "execution": execution, "reference": reference})
        return self._c.request("POST", "/v1/locks", body=body, idempotency_key=idempotency_key)

    def get(self, lock_id: str) -> Lock:
        return self._c.request("GET", f"/v1/locks/{lock_id}")

    def list(self, **query: Any) -> Page:
        """Filters as in the API: status, customerId, reference, maturityFrom, maturityTo."""
        return self._c.request("GET", "/v1/locks", query=query)

    def settle(
        self,
        lock_id: str,
        *,
        execution: str | None = None,
        idempotency_key: str | None = None,
    ) -> LockWithTransactions:
        return self._c.request(
            "POST",
            f"/v1/locks/{lock_id}/settle",
            body=_clean({"execution": execution}),
            idempotency_key=idempotency_key,
        )

    def cancel(
        self,
        lock_id: str,
        *,
        execution: str | None = None,
        preview_only: bool | None = None,
        max_cost: str | None = None,
        idempotency_key: str | None = None,
    ) -> Cancellation:
        """Price an early exit (preview_only=True), or confirm it. Pass the previewed cost as
        max_cost to refuse a higher price: WeaveOSError PRICE_MOVED, and nothing changes."""
        body = _clean({"execution": execution, "previewOnly": preview_only, "maxCost": max_cost})
        return self._c.request(
            "POST",
            f"/v1/locks/{lock_id}/cancel",
            body=body,
            idempotency_key=idempotency_key,
        )

    def preview(self, lock_id: str, market_rate: str) -> SettlementPreview:
        return self._c.request(
            "GET", f"/v1/locks/{lock_id}/preview", query={"marketRate": market_rate}
        )

    def drawdown(
        self,
        lock_id: str,
        usdc_amount: str,
        *,
        execution: str | None = None,
        idempotency_key: str | None = None,
    ) -> DrawdownResult:
        """Window locks: settle usdc_amount (USDC minor units) of the USDC leg now, at the
        locked rate, inside the window. Returns the amounts, what will be left, and the
        transactions to sign (unsigned) or those WeaveOS sent (managed)."""
        body = _clean({"usdcAmount": usdc_amount, "execution": execution})
        return self._c.request(
            "POST",
            f"/v1/locks/{lock_id}/drawdowns",
            body=body,
            idempotency_key=idempotency_key,
        )

    def drawdowns(self, lock_id: str, **query: Any) -> Page:
        """A window lock's confirmed drawdowns, newest first (limit, startingAfter)."""
        return self._c.request("GET", f"/v1/locks/{lock_id}/drawdowns", query=query)

    def wait_for(
        self,
        lock_id: str,
        statuses: tuple = ("active", "settled", "cancelled", "defaulted", "expired"),
        *,
        timeout: float = 120.0,
        interval: float = 2.0,
    ) -> Lock:
        """Poll until the lock reaches one of `statuses` (default: any but pending)."""
        end = time.monotonic() + timeout
        while True:
            lock = self.get(lock_id)
            if lock["status"] in statuses:
                return lock
            if time.monotonic() > end:
                raise WeaveOSError(0, "TIMEOUT", f"Lock {lock_id} is still {lock['status']}.")
            time.sleep(interval)


class Customers(_Resource):
    def create(self, *, idempotency_key: str | None = None, **body: Any) -> Customer:
        return self._c.request("POST", "/v1/customers", body=body, idempotency_key=idempotency_key)

    def get(self, customer_id: str) -> Customer:
        return self._c.request("GET", f"/v1/customers/{customer_id}")

    def list(self, **query: Any) -> Page:
        return self._c.request("GET", "/v1/customers", query=query)

    def start_kyb(
        self, customer_id: str, *, idempotency_key: str | None = None, **body: Any
    ) -> Kyb:
        return self._c.request(
            "POST", f"/v1/customers/{customer_id}/kyb", body=body, idempotency_key=idempotency_key
        )

    def wait_for_kyb(
        self, customer_id: str, *, timeout: float = 120.0, interval: float = 2.0
    ) -> Customer:
        """Poll until the customer's checks are decided (approved or rejected)."""
        end = time.monotonic() + timeout
        while True:
            c = self.get(customer_id)
            if c["kybStatus"] in ("approved", "rejected"):
                return c
            if time.monotonic() > end:
                raise WeaveOSError(
                    0, "TIMEOUT", f"Customer {customer_id} is still {c['kybStatus']}."
                )
            time.sleep(interval)


class CustomerTokens(_Resource):
    def create(
        self,
        customer_id: str,
        origin: str,
        *,
        ttl_seconds: int | None = None,
        idempotency_key: str | None = None,
    ) -> CustomerToken:
        """For the Lock button widget: call from your server, hand the token to the browser."""
        body = _clean({"customerId": customer_id, "origin": origin, "ttlSeconds": ttl_seconds})
        res, replayed = self._c._send(
            "POST", "/v1/customer-tokens", body=body, idempotency_key=idempotency_key
        )
        return _require_secret(res, replayed, "token", "Create a new customer token.")


class RatesResource(_Resource):
    def get(
        self, *, pair: str, side: str, usdc_notional: str, tenor_seconds: list[int] | int
    ) -> Rates:
        tenors = tenor_seconds if isinstance(tenor_seconds, list) else [tenor_seconds]
        return self._c.request(
            "GET",
            "/v1/rates",
            query={
                "pair": pair,
                "side": side,
                "usdcNotional": usdc_notional,
                "tenorSeconds": ",".join(str(t) for t in tenors),
            },
        )


class LimitsResource(_Resource):
    def get(self, customer_id: str | None = None) -> Limits:
        return self._c.request("GET", "/v1/limits", query={"customerId": customer_id})


class Webhooks(_Resource):
    def create(
        self,
        url: str,
        events: builtins.list[str],
        *,
        description: str | None = None,
        idempotency_key: str | None = None,
    ) -> WebhookWithSecret:
        body = _clean({"url": url, "events": events, "description": description})
        res, replayed = self._c._send(
            "POST", "/v1/webhooks", body=body, idempotency_key=idempotency_key
        )
        endpoint = res.get("id") if isinstance(res, dict) else None
        return _require_secret(
            res,
            replayed,
            "secret",
            f"Rotate the secret of webhook endpoint {endpoint}, or delete it and create a new one.",
        )

    def list(self) -> dict[str, builtins.list[Webhook]]:
        return self._c.request("GET", "/v1/webhooks")

    def delete(self, webhook_id: str) -> None:
        self._c.request("DELETE", f"/v1/webhooks/{webhook_id}")

    def deliveries(self, webhook_id: str, **query: Any) -> Page:
        """The endpoint's delivery log: each delivery, newest first, with every HTTP attempt."""
        return self._c.request("GET", f"/v1/webhooks/{webhook_id}/deliveries", query=query)

    def rotate_secret(
        self, webhook_id: str, *, idempotency_key: str | None = None
    ) -> WebhookWithSecret:
        res, replayed = self._c._send(
            "POST", f"/v1/webhooks/{webhook_id}/rotate-secret", idempotency_key=idempotency_key
        )
        return _require_secret(
            res, replayed, "secret", "Rotate the secret again (with a new idempotency key)."
        )


class Events(_Resource):
    def list(self, **query: Any) -> Page:
        return self._c.request("GET", "/v1/events", query=query)

    def get(self, event_id: str) -> Event:
        return self._c.request("GET", f"/v1/events/{event_id}")

    def deliveries(self, event_id: str) -> dict[str, builtins.list[WebhookDelivery]]:
        """Every delivery of the event to your endpoints, with each HTTP attempt."""
        return self._c.request("GET", f"/v1/events/{event_id}/deliveries")

    def replay(self, event_id: str, *, idempotency_key: str | None = None) -> Any:
        return self._c.request(
            "POST", f"/v1/events/{event_id}/replay", idempotency_key=idempotency_key
        )

    def wait_for(
        self,
        type: WeaveOSEventType,
        where: Callable[[Event], bool] = lambda e: True,
        *,
        timeout: float = 120.0,
        interval: float = 2.0,
    ) -> Event:
        """Wait for an event without a webhook endpoint: polls the event log."""
        end = time.monotonic() + timeout
        while True:
            for e in self._c.paginate(self.list, type=type, limit=100):
                if where(e):
                    return e
            if time.monotonic() > end:
                raise WeaveOSError(0, "TIMEOUT", f"No {type} event yet.")
            time.sleep(interval)


class Sandbox(_Resource):
    """Testing tools; they work only in the sandbox (sk_test_ keys).

    Anywhere else they raise WeaveOSError with status 422 and code NOT_AVAILABLE_IN_MODE.
    """

    def faucet(
        self,
        customer_id: str,
        *,
        wallet: str | None = None,
        eurc: bool = False,
        idempotency_key: str | None = None,
    ) -> FaucetGrant:
        """15 test USDC once a day; eurc=True adds 15 test EURC (only buy_base needs it)."""
        body = _clean({"customerId": customer_id, "wallet": wallet, "eurc": eurc or None})
        return self._c.request(
            "POST", "/v1/sandbox/faucet", body=body, idempotency_key=idempotency_key
        )

    def advance(
        self, lock_id: str, to: str = "maturity", *, idempotency_key: str | None = None
    ) -> LockWithTransactions:
        """Move a lock's maturity to now (to="maturity") or past its grace (to="grace_end").
        A window lock moves its window too, and can go to "window_start" (the window opens
        now) or "mid_window" (now is halfway through it)."""
        return self._c.request(
            "POST",
            f"/v1/sandbox/locks/{lock_id}/advance",
            body={"to": to},
            idempotency_key=idempotency_key,
        )

    def move_rate(
        self,
        bps: int,
        *,
        duration_seconds: int | None = None,
        idempotency_key: str | None = None,
    ) -> Scenario:
        body = _clean({"type": "rate_move", "bps": bps, "durationSeconds": duration_seconds})
        return self._c.request(
            "POST", "/v1/sandbox/scenarios", body=body, idempotency_key=idempotency_key
        )

    def expire_quote(self, quote_id: str, *, idempotency_key: str | None = None) -> Quote:
        return self._c.request(
            "POST", f"/v1/sandbox/quotes/{quote_id}/expire", idempotency_key=idempotency_key
        )

    def activate_partner(
        self, *, payout: str | None = None, idempotency_key: str | None = None
    ) -> SandboxPartner:
        """Activate your payout address for markups (sandbox only, free; test USDC only)."""
        return self._c.request(
            "POST",
            "/v1/sandbox/partner/activate",
            body=_clean({"payout": payout}),
            idempotency_key=idempotency_key,
        )

    def run_hedge_rule_next(self, rule_id: str) -> HedgeRuleRun:
        """Run a hedge rule's next payment now instead of waiting for its schedule."""
        return self._c.request("POST", f"/v1/sandbox/hedge-rules/{rule_id}/run-next")


class HedgeRules(_Resource):
    """Standing rules ("hedge 70% of monthly euro payroll") the scheduler quotes and locks."""

    def create(self, *, idempotency_key: str | None = None, **body: Any) -> HedgeRule:
        """Fields as in the API (camelCase): customerId, name, pair, side, amount,
        amountCurrency, hedgeBps, cadence, tenorSeconds, execution, maxPerRunUsdc."""
        return self._c.request(
            "POST", "/v1/hedge-rules", body=body, idempotency_key=idempotency_key
        )

    def get(self, rule_id: str) -> HedgeRule:
        return self._c.request("GET", f"/v1/hedge-rules/{rule_id}")

    def list(self, **query: Any) -> Page:
        """Filters as in the API: customerId, status."""
        return self._c.request("GET", "/v1/hedge-rules", query=query)

    def update(self, rule_id: str, *, idempotency_key: str | None = None, **body: Any) -> HedgeRule:
        """Change name, amount, hedgeBps, maxPerRunUsdc or status (active, paused)."""
        return self._c.request(
            "POST", f"/v1/hedge-rules/{rule_id}", body=body, idempotency_key=idempotency_key
        )

    def pause(self, rule_id: str) -> HedgeRule:
        return self.update(rule_id, status="paused")

    def resume(self, rule_id: str) -> HedgeRule:
        """Active again from the next payment that is still far enough away to lock."""
        return self.update(rule_id, status="active")

    def archive(self, rule_id: str) -> HedgeRule:
        """Stop the rule for good; it and its runs stay readable."""
        return self._c.request("DELETE", f"/v1/hedge-rules/{rule_id}")

    def runs(self, rule_id: str, **query: Any) -> Page:
        """The rule's runs, newest first: one per payment it reached."""
        return self._c.request("GET", f"/v1/hedge-rules/{rule_id}/runs", query=query)


class Account(_Resource):
    """The signed-in user and their organisations, and signing out. Session only."""

    def me(self) -> Me:
        return self._c.request("GET", "/v1/me")

    def create_organisation(self, name: str, *, idempotency_key: str | None = None) -> Organisation:
        """A new organisation (test mode in the sandbox), with the user as owner."""
        return self._c.request(
            "POST", "/v1/organisations", body={"name": name}, idempotency_key=idempotency_key
        )

    def sign_out(self) -> Any:
        """End the session: the token stops working."""
        return self._c.request("DELETE", "/v1/auth/session")


class ApiKeys(_Resource):
    """The organisation's API keys. Session only, with organisation set: an API key can never
    list or mint keys. Creating and revoking need the owner or admin role."""

    def create(
        self, name: str, scopes: builtins.list[str], *, idempotency_key: str | None = None
    ) -> ApiKeyWithSecret:
        """The secret is in this response only."""
        res, replayed = self._c._send(
            "POST",
            "/v1/api-keys",
            body={"name": name, "scopes": scopes},
            idempotency_key=idempotency_key,
        )
        key = res.get("id") if isinstance(res, dict) else None
        return _require_secret(res, replayed, "secret", f"Revoke key {key} and create another.")

    def list(self) -> dict[str, builtins.list[ApiKey]]:
        return self._c.request("GET", "/v1/api-keys")

    def revoke(self, key_id: str) -> ApiKey:
        return self._c.request("DELETE", f"/v1/api-keys/{key_id}")


class WeaveOS:
    """One client per API key (or session). Use as a context manager, or call close().

    session_token (instead of api_key) is a signed-in session from sign_in_with_google, for
    WeaveOS's own apps on their servers; organisation says which of the user's organisations to
    act in (account routes need none).
    """

    def __init__(
        self,
        api_key: str | None = None,
        *,
        session_token: str | None = None,
        organisation: str | None = None,
        base_url: str = DEFAULT_BASE_URL,
        max_retries: int = 2,
        timeout: float = 30.0,
        http_client: httpx.Client | None = None,
    ) -> None:
        if api_key and session_token:
            raise ValueError("WeaveOS: pass api_key or session_token, not both.")
        if not api_key and not session_token:
            raise ValueError("WeaveOS: pass api_key (sk_test_... from the sandbox).")
        self.base_url = base_url.rstrip("/")
        self._key = api_key
        self._session = session_token
        self._organisation = organisation
        self._max_retries = max_retries
        self._http = http_client or httpx.Client(timeout=timeout)
        self.quotes = Quotes(self)
        self.locks = Locks(self)
        self.customers = Customers(self)
        self.customer_tokens = CustomerTokens(self)
        self.rates = RatesResource(self)
        self.limits = LimitsResource(self)
        self.webhooks = Webhooks(self)
        self.events = Events(self)
        self.sandbox = Sandbox(self)
        self.hedge_rules = HedgeRules(self)
        self.account = Account(self)
        self.api_keys = ApiKeys(self)

    def __enter__(self) -> Self:
        return self

    def __exit__(self, *exc: object) -> None:
        self.close()

    def close(self) -> None:
        self._http.close()

    def request(
        self,
        method: str,
        path: str,
        *,
        body: Mapping[str, Any] | None = None,
        query: Mapping[str, Any] | None = None,
        idempotency_key: str | None = None,
        on_behalf_of: str | None = None,
    ) -> Any:
        """Send one request; the resource methods are thin wrappers around this.

        ``on_behalf_of`` (platform admins only): act for this organisation, sent as the
        ``WeaveOS-On-Behalf-Of`` header.
        """
        return self._send(
            method,
            path,
            body=body,
            query=query,
            idempotency_key=idempotency_key,
            on_behalf_of=on_behalf_of,
        )[0]

    def _send(
        self,
        method: str,
        path: str,
        *,
        body: Mapping[str, Any] | None = None,
        query: Mapping[str, Any] | None = None,
        idempotency_key: str | None = None,
        on_behalf_of: str | None = None,
    ) -> tuple[Any, bool]:
        """request(), plus whether the API replayed a stored response (Idempotent-Replayed)."""
        headers = {"accept": "application/json"}
        if self._session:
            headers["cookie"] = f"{_SESSION_COOKIE}={quote(self._session, safe='')}"
            if self._organisation:
                headers["weaveos-organisation"] = self._organisation
        else:
            headers["authorization"] = f"Bearer {self._key}"
        if method == "POST":
            headers["idempotency-key"] = idempotency_key or str(uuid.uuid4())
        if on_behalf_of:
            headers["weaveos-on-behalf-of"] = on_behalf_of
        params = {k: str(v) for k, v in (query or {}).items() if v is not None}
        attempt = 0
        while True:
            try:
                res = self._http.request(
                    method,
                    f"{self.base_url}{path}",
                    headers=headers,
                    params=params,
                    json=dict(body or {}) if method == "POST" else None,
                )
            except httpx.TransportError as e:
                if attempt < self._max_retries:
                    time.sleep(_backoff(attempt))
                    attempt += 1
                    continue
                raise WeaveOSError(
                    0, "NETWORK_ERROR", f"Could not reach {self.base_url}: {e}"
                ) from e
            if res.is_success:
                replayed = res.headers.get("idempotent-replayed", "").lower() == "true"
                return (None if res.status_code == 204 else res.json()), replayed
            after = res.headers.get("retry-after", "")
            # A wait longer than a minute (the faucet's once a day) is an answer, not a blip.
            seconds = after.isascii() and after.isdigit()
            waitable = not (seconds and int(after) > _MAX_RETRY_AFTER_S)
            # The same key is still running: wait, then ask again with that key for its result.
            in_use = res.status_code == 409 and _error_code(res) == "IDEMPOTENCY_KEY_IN_USE"
            retryable = res.status_code == 429 or res.status_code >= 500 or in_use
            if retryable and waitable and attempt < self._max_retries:
                time.sleep(float(after) if seconds else _backoff(attempt))
                attempt += 1
                continue
            raise WeaveOSError.from_response(res)

    def paginate(self, list_fn: Callable[..., Page], **params: Any) -> Iterator[Any]:
        """Every item of a list, page after page: paginate(weaveos.customers.list, limit=50)."""
        while True:
            page = list_fn(**params)
            yield from page["data"]
            if not page.get("hasMore") or not page.get("nextCursor"):
                return
            params["startingAfter"] = page["nextCursor"]

    @staticmethod
    def sign_in_with_google(
        base_url: str,
        id_token: str,
        *,
        forwarded_for: str | None = None,
        http_client: httpx.Client | None = None,
    ) -> GoogleSignIn:
        """Sign in with the ID token Google returned to your server's OAuth callback (WeaveOS's
        own apps). Pass session_token to WeaveOS(session_token=...). forwarded_for is the
        visitor's IP, for the API's per-address rate limit."""
        http = http_client or httpx.Client(timeout=30.0)
        headers = {"idempotency-key": str(uuid.uuid4()), "accept": "application/json"}
        if forwarded_for:
            headers["x-forwarded-for"] = forwarded_for
        res = http.post(
            f"{base_url.rstrip('/')}/v1/auth/google", headers=headers, json={"idToken": id_token}
        )
        if not res.is_success:
            raise WeaveOSError.from_response(res)
        # A replay never carries the cookie (the API does not store it): not signed in.
        for c in res.headers.get_list("set-cookie"):
            m = _SESSION_RE.match(c.strip())
            if m and m.group(1):
                return {"me": cast(Me, res.json()), "session_token": unquote(m.group(1))}
        raise WeaveOSError(
            0,
            "SECRET_NOT_REPLAYED",
            "The sign-in answer has no session cookie. Sign in with Google again.",
        )

    @staticmethod
    def signup(
        base_url: str,
        email: str,
        *,
        organisation_name: str | None = None,
        http_client: httpx.Client | None = None,
    ) -> SandboxAccount:
        """Get a sandbox key without signing in (sandbox only, 5 an hour per address)."""
        http = http_client or httpx.Client(timeout=30.0)
        res = http.post(
            f"{base_url.rstrip('/')}/v1/sandbox/signup",
            headers={"idempotency-key": str(uuid.uuid4())},
            json=_clean({"email": email, "organisationName": organisation_name}),
        )
        if not res.is_success:
            raise WeaveOSError.from_response(res)
        return cast(SandboxAccount, res.json())

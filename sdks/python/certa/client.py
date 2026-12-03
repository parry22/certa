"""The Certa API client (sync, on httpx).

- Every POST gets an Idempotency-Key (a fresh UUID unless you pass one), kept across
  retries, so a retried request never does the work twice.
- 429, 5xx, 409 IDEMPOTENCY_KEY_IN_USE and network failures are retried with backoff,
  honouring Retry-After.
- A replayed response that lacks a one-time secret (webhook secret, customer token) is
  raised as SECRET_NOT_REPLAYED rather than returned without it.
- Errors are raised as CertaError with the API's code, message and request id.
"""

from __future__ import annotations

import builtins
import random
import sys
import time
import uuid
from collections.abc import Iterator, Mapping
from typing import Any, Callable, TypeVar, cast

import httpx

if sys.version_info >= (3, 11):
    from typing import Self
else:
    from typing_extensions import Self

from .errors import CertaError
from .models import (
    Cancellation,
    Customer,
    CustomerToken,
    Event,
    FaucetGrant,
    Kyb,
    Limits,
    Lock,
    LockWithTransactions,
    Quote,
    Rates,
    SandboxAccount,
    SandboxPartner,
    Scenario,
    SettlementPreview,
    Webhook,
    WebhookWithSecret,
)
from .models import (
    EventType as CertaEventType,
)

__all__ = ["DEFAULT_BASE_URL", "Certa"]

DEFAULT_BASE_URL = "https://api.certa.xyz"
T = TypeVar("T")
Page = dict[str, Any]


# Retry-After values above this are raised to the caller instead of slept through.
_MAX_RETRY_AFTER_S = 60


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
    raise CertaError(0, "SECRET_NOT_REPLAYED", message)


class _Resource:
    def __init__(self, client: Certa) -> None:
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
        max_cost to refuse a higher price: CertaError PRICE_MOVED, and nothing changes."""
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
                raise CertaError(0, "TIMEOUT", f"Lock {lock_id} is still {lock['status']}.")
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
                raise CertaError(0, "TIMEOUT", f"Customer {customer_id} is still {c['kybStatus']}.")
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

    def replay(self, event_id: str, *, idempotency_key: str | None = None) -> Any:
        return self._c.request(
            "POST", f"/v1/events/{event_id}/replay", idempotency_key=idempotency_key
        )

    def wait_for(
        self,
        type: CertaEventType,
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
                raise CertaError(0, "TIMEOUT", f"No {type} event yet.")
            time.sleep(interval)


class Sandbox(_Resource):
    """Testing tools; they exist only in the sandbox (Arc testnet)."""

    def faucet(
        self,
        customer_id: str,
        *,
        wallet: str | None = None,
        idempotency_key: str | None = None,
    ) -> FaucetGrant:
        body = _clean({"customerId": customer_id, "wallet": wallet})
        return self._c.request(
            "POST", "/v1/sandbox/faucet", body=body, idempotency_key=idempotency_key
        )

    def advance(
        self, lock_id: str, to: str = "maturity", *, idempotency_key: str | None = None
    ) -> LockWithTransactions:
        """Move a lock's maturity to now (to="maturity") or past its grace (to="grace_end")."""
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
        """Activate your payout address for markups (a local sandbox run; test USDC only)."""
        return self._c.request(
            "POST",
            "/v1/sandbox/partner/activate",
            body=_clean({"payout": payout}),
            idempotency_key=idempotency_key,
        )


class Certa:
    """One client per API key. Use as a context manager, or call close()."""

    def __init__(
        self,
        api_key: str,
        *,
        base_url: str = DEFAULT_BASE_URL,
        max_retries: int = 2,
        timeout: float = 30.0,
        http_client: httpx.Client | None = None,
    ) -> None:
        if not api_key:
            raise ValueError("Certa: pass api_key (sk_test_... from the sandbox).")
        self.base_url = base_url.rstrip("/")
        self._key = api_key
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
    ) -> Any:
        """Send one request; the resource methods are thin wrappers around this."""
        return self._send(method, path, body=body, query=query, idempotency_key=idempotency_key)[0]

    def _send(
        self,
        method: str,
        path: str,
        *,
        body: Mapping[str, Any] | None = None,
        query: Mapping[str, Any] | None = None,
        idempotency_key: str | None = None,
    ) -> tuple[Any, bool]:
        """request(), plus whether the API replayed a stored response (Idempotent-Replayed)."""
        headers = {"authorization": f"Bearer {self._key}", "accept": "application/json"}
        if method == "POST":
            headers["idempotency-key"] = idempotency_key or str(uuid.uuid4())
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
                raise CertaError(0, "NETWORK_ERROR", f"Could not reach {self.base_url}: {e}") from e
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
            raise CertaError.from_response(res)

    def paginate(self, list_fn: Callable[..., Page], **params: Any) -> Iterator[Any]:
        """Every item of a list, page after page: paginate(certa.customers.list, limit=50)."""
        while True:
            page = list_fn(**params)
            yield from page["data"]
            if not page.get("hasMore") or not page.get("nextCursor"):
                return
            params["startingAfter"] = page["nextCursor"]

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
            raise CertaError.from_response(res)
        return cast(SandboxAccount, res.json())

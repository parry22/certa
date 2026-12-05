"""Types of the WeaveOS API, generated from its OpenAPI spec. Do not edit by hand."""

from __future__ import annotations

import sys
from typing import Any, Dict, List, Literal, Optional, Union

if sys.version_info >= (3, 11):
    from typing import NotRequired, TypedDict
else:
    from typing_extensions import NotRequired, TypedDict


Uuid = str

Address = str

TxHash = str

Amount = str

DecimalString = str

Timestamp = str

Pair = Literal["USDC/EURC"]

Side = Literal["sell_base", "buy_base"]

Mode = Literal["test", "live"]

Scope = Literal["read", "quote", "lock", "admin"]

Role = Literal["owner", "admin", "developer", "viewer"]

Execution = Literal["unsigned", "managed"]

LockStatus = Literal["pending", "active", "settled", "cancelled", "defaulted", "expired"]


class Error(TypedDict):
    code: Literal["INVALID_REQUEST", "UNAUTHORIZED", "FORBIDDEN", "NOT_FOUND", "CONFLICT", "IDEMPOTENCY_KEY_REUSED", "IDEMPOTENCY_KEY_IN_USE", "RATE_LIMITED", "TENOR_OUT_OF_RANGE", "STALE_PRICE", "FEEDS_DISAGREE", "LIMIT_EXCEEDED", "INSUFFICIENT_LIQUIDITY", "KYB_REQUIRED", "QUOTE_EXPIRED", "QUOTE_USED", "PRICE_MOVED", "WRONG_STATE", "NOT_AVAILABLE_IN_MODE", "PARTNER_NOT_ACTIVE", "WALLET_SCREENING_FAILED", "TRANSACTION_FAILED", "FAUCET_EMPTY", "UNAVAILABLE", "INTERNAL"]
    message: str
    field: Optional[str]
    docsUrl: str
    requestId: str
    detail: NotRequired[Dict[str, Any]]


class Page(TypedDict):
    hasMore: bool
    nextCursor: Union["Uuid", None]


class QuoteRequest(TypedDict):
    pair: "Pair"
    side: "Side"
    usdcNotional: "Amount"
    tenorSeconds: NotRequired[int]
    maturity: NotRequired["Timestamp"]
    windowStart: NotRequired["Timestamp"]
    customerId: "Uuid"
    wallet: NotRequired["Address"]
    receiver: NotRequired["Address"]
    markupBps: NotRequired[int]


class Quote(TypedDict):
    id: "Uuid"
    mode: "Mode"
    pair: "Pair"
    side: "Side"
    customerId: "Uuid"
    wallet: "Address"
    receiver: "Address"
    usdcNotional: "Amount"
    deliverAmount: "Amount"
    receiveAmount: "Amount"
    rate: "DecimalString"
    fee: "Amount"
    partnerMarkup: "Amount"
    deposit: "Amount"
    maturity: "Timestamp"
    windowStart: NotRequired[Union["Timestamp", None]]
    expiresAt: "Timestamp"
    createdAt: "Timestamp"
    status: Literal["open", "used", "expired"]
    signature: Dict[str, Any]


class ExecutionRequest(TypedDict):
    execution: NotRequired["Execution"]


class LockRequest(TypedDict):
    quoteId: "Uuid"
    execution: NotRequired["Execution"]
    reference: NotRequired["LockReference"]

LockReference = str


class Transaction(TypedDict):
    """One transaction for the customer's wallet to sign and send, in order."""

    chainId: int
    to: "Address"
    data: str
    value: "Amount"
    description: str


class Lock(TypedDict):
    id: "Uuid"
    mode: "Mode"
    status: "LockStatus"
    quoteId: "Uuid"
    customerId: "Uuid"
    reference: Union["LockReference", None]
    pair: "Pair"
    side: "Side"
    wallet: "Address"
    receiver: "Address"
    usdcNotional: "Amount"
    deliverAmount: "Amount"
    receiveAmount: "Amount"
    rate: "DecimalString"
    fee: "Amount"
    partnerMarkup: "Amount"
    deposit: "Amount"
    maturity: "Timestamp"
    window: NotRequired[Union["LockWindow", None]]
    createdAt: "Timestamp"
    openedAt: NotRequired[Union["Timestamp", None]]
    confirmedAt: NotRequired[Union["Timestamp", None]]
    closedAt: NotRequired[Union["Timestamp", None]]
    chain: Dict[str, Any]


class LockFields(TypedDict):
    id: "Uuid"
    mode: "Mode"
    status: "LockStatus"
    quoteId: "Uuid"
    customerId: "Uuid"
    reference: Union["LockReference", None]
    pair: "Pair"
    side: "Side"
    wallet: "Address"
    receiver: "Address"
    usdcNotional: "Amount"
    deliverAmount: "Amount"
    receiveAmount: "Amount"
    rate: "DecimalString"
    fee: "Amount"
    partnerMarkup: "Amount"
    deposit: "Amount"
    maturity: "Timestamp"
    window: NotRequired[Union["LockWindow", None]]
    createdAt: "Timestamp"
    openedAt: NotRequired[Union["Timestamp", None]]
    confirmedAt: NotRequired[Union["Timestamp", None]]
    closedAt: NotRequired[Union["Timestamp", None]]
    chain: Dict[str, Any]


class LockWithTransactions(TypedDict):
    id: "Uuid"
    mode: "Mode"
    status: "LockStatus"
    quoteId: "Uuid"
    customerId: "Uuid"
    reference: Union["LockReference", None]
    pair: "Pair"
    side: "Side"
    wallet: "Address"
    receiver: "Address"
    usdcNotional: "Amount"
    deliverAmount: "Amount"
    receiveAmount: "Amount"
    rate: "DecimalString"
    fee: "Amount"
    partnerMarkup: "Amount"
    deposit: "Amount"
    maturity: "Timestamp"
    window: NotRequired[Union["LockWindow", None]]
    createdAt: "Timestamp"
    openedAt: NotRequired[Union["Timestamp", None]]
    confirmedAt: NotRequired[Union["Timestamp", None]]
    closedAt: NotRequired[Union["Timestamp", None]]
    chain: Dict[str, Any]
    transactions: List["Transaction"]
    submitted: List["TxHash"]


class LockWindow(TypedDict):
    windowStart: "Timestamp"
    drawdowns: int
    drawnUsdc: "Amount"
    remaining: "WindowRemainder"


class WindowRemainder(TypedDict):
    usdcNotional: "Amount"
    deliverAmount: "Amount"
    receiveAmount: "Amount"
    deposit: "Amount"


class DrawdownRequest(TypedDict):
    usdcAmount: "Amount"
    execution: NotRequired["Execution"]


class DrawdownResult(TypedDict):
    lockId: "Uuid"
    usdcAmount: "Amount"
    deliverAmount: "Amount"
    receiveAmount: "Amount"
    depositReleased: "Amount"
    remaining: "WindowRemainder"
    transactions: List["Transaction"]
    submitted: List["TxHash"]


class Drawdown(TypedDict):
    """One drawdown of a window lock, as the chain confirmed it."""

    id: "Uuid"
    seq: int
    usdcAmount: "Amount"
    deliverAmount: "Amount"
    receiveAmount: "Amount"
    depositReleased: "Amount"
    txHash: "TxHash"
    at: "Timestamp"


class LockWithDrawdown(TypedDict):
    id: "Uuid"
    mode: "Mode"
    status: "LockStatus"
    quoteId: "Uuid"
    customerId: "Uuid"
    reference: Union["LockReference", None]
    pair: "Pair"
    side: "Side"
    wallet: "Address"
    receiver: "Address"
    usdcNotional: "Amount"
    deliverAmount: "Amount"
    receiveAmount: "Amount"
    rate: "DecimalString"
    fee: "Amount"
    partnerMarkup: "Amount"
    deposit: "Amount"
    maturity: "Timestamp"
    window: NotRequired[Union["LockWindow", None]]
    createdAt: "Timestamp"
    openedAt: NotRequired[Union["Timestamp", None]]
    confirmedAt: NotRequired[Union["Timestamp", None]]
    closedAt: NotRequired[Union["Timestamp", None]]
    chain: Dict[str, Any]
    drawdown: "Drawdown"


class CancelRequest(TypedDict):
    execution: NotRequired["Execution"]
    previewOnly: NotRequired[bool]
    maxCost: NotRequired["Amount"]


class Cancellation(TypedDict):
    lockId: "Uuid"
    cost: "Amount"
    refund: "Amount"
    extraDue: NotRequired["Amount"]
    expiresAt: "Timestamp"
    transactions: List["Transaction"]
    submitted: List["TxHash"]


class SettlementPreview(TypedDict):
    lockId: "Uuid"
    deliverAmount: "Amount"
    receiveAmount: "Amount"
    lockedRate: "DecimalString"
    marketRate: "DecimalString"
    valueAtMarket: "Amount"
    gainVsMarket: str


class CustomerRequest(TypedDict):
    externalId: NotRequired[str]
    name: str
    country: str
    wallets: NotRequired[List["Address"]]
    managedWallet: NotRequired[bool]


class Customer(TypedDict):
    id: "Uuid"
    mode: "Mode"
    externalId: Optional[str]
    name: str
    country: str
    wallets: List["Address"]
    managedWallet: NotRequired[Union["Address", None]]
    kybStatus: "KybStatus"
    createdAt: "Timestamp"

KybStatus = Literal["not_started", "pending", "approved", "rejected"]


class KybRequest(TypedDict):
    company: str
    country: str


class Kyb(TypedDict):
    customerId: "Uuid"
    status: "KybStatus"
    updatedAt: "Timestamp"


class Rates(TypedDict):
    pair: "Pair"
    side: "Side"
    usdcNotional: "Amount"
    spot: "DecimalString"
    asOf: "Timestamp"
    rates: List[Dict[str, Any]]


class Limits(TypedDict):
    scope: Literal["customer", "partner"]
    customerId: NotRequired[Union["Uuid", None]]
    perLock: "Amount"
    remaining: "Amount"
    open: NotRequired["Amount"]

EventType = Literal["quote.expired", "lock.created", "lock.maturing", "lock.settled", "lock.cancelled", "lock.defaulted", "lock.drawdown", "deposit.low", "customer.kyb_updated", "hedge_rule.fired", "hedge_rule.failed", "hedge_rule.due"]


class Event(TypedDict):
    id: "Uuid"
    type: "EventType"
    mode: "Mode"
    createdAt: "Timestamp"
    data: Dict[str, Any]


class QuoteEvent(TypedDict):
    """An event about a quote (`quote.expired`)."""

    id: "Uuid"
    type: "EventType"
    mode: "Mode"
    createdAt: "Timestamp"
    data: "Quote"


class LockEvent(TypedDict):
    """An event about a lock (`lock.*` and `deposit.low`)."""

    id: "Uuid"
    type: "EventType"
    mode: "Mode"
    createdAt: "Timestamp"
    data: "Lock"


class LockDrawdownEvent(TypedDict):
    """A window lock's drawdown (`lock.drawdown`)."""

    id: "Uuid"
    type: "EventType"
    mode: "Mode"
    createdAt: "Timestamp"
    data: "LockWithDrawdown"


class CustomerEvent(TypedDict):
    """An event about a customer (`customer.kyb_updated`)."""

    id: "Uuid"
    type: "EventType"
    mode: "Mode"
    createdAt: "Timestamp"
    data: "Customer"


class WebhookRequest(TypedDict):
    url: str
    events: List["EventType"]
    description: NotRequired[str]

DeliveryStatus = Literal["pending", "succeeded", "failed", "cancelled"]


class WebhookDelivery(TypedDict):
    id: "Uuid"
    eventId: "Uuid"
    eventType: "EventType"
    endpointId: "Uuid"
    status: "DeliveryStatus"
    attempts: int
    nextAttemptAt: "Timestamp"
    lastStatusCode: Optional[int]
    lastError: Optional[str]
    replayOf: Union["Uuid", None]
    createdAt: "Timestamp"
    updatedAt: "Timestamp"
    log: List["DeliveryAttempt"]


class DeliveryAttempt(TypedDict):
    attempt: int
    outcome: Literal["delivered", "failed"]
    httpStatus: Optional[int]
    error: Optional[str]
    startedAt: "Timestamp"
    finishedAt: "Timestamp"
    durationMs: int


class Webhook(TypedDict):
    id: "Uuid"
    mode: "Mode"
    url: str
    events: List["EventType"]
    description: NotRequired[Optional[str]]
    enabled: bool
    createdAt: "Timestamp"


class WebhookFields(TypedDict):
    id: "Uuid"
    mode: "Mode"
    url: str
    events: List["EventType"]
    description: NotRequired[Optional[str]]
    enabled: bool
    createdAt: "Timestamp"


class WebhookWithSecret(TypedDict):
    id: "Uuid"
    mode: "Mode"
    url: str
    events: List["EventType"]
    description: NotRequired[Optional[str]]
    enabled: bool
    createdAt: "Timestamp"
    secret: NotRequired[str]


class Organisation(TypedDict):
    id: "Uuid"
    name: str
    mode: "Mode"
    role: "Role"
    createdAt: "Timestamp"


class Me(TypedDict):
    id: "Uuid"
    email: str
    platformAdmin: bool
    organisations: List["Organisation"]


class ApiKey(TypedDict):
    id: "Uuid"
    name: str
    prefix: str
    mode: "Mode"
    scopes: List["Scope"]
    createdAt: "Timestamp"
    lastUsedAt: Union["Timestamp", None]
    revokedAt: Union["Timestamp", None]


class ApiKeyWithSecret(TypedDict):
    id: "Uuid"
    name: str
    prefix: str
    mode: "Mode"
    scopes: List["Scope"]
    createdAt: "Timestamp"
    lastUsedAt: Union["Timestamp", None]
    revokedAt: Union["Timestamp", None]
    secret: NotRequired[str]


class ApiKeyFields(TypedDict):
    id: "Uuid"
    name: str
    prefix: str
    mode: "Mode"
    scopes: List["Scope"]
    createdAt: "Timestamp"
    lastUsedAt: Union["Timestamp", None]
    revokedAt: Union["Timestamp", None]


class CustomerTokenRequest(TypedDict):
    customerId: "Uuid"
    origin: str
    ttlSeconds: NotRequired[int]


class CustomerToken(TypedDict):
    token: NotRequired[str]
    customerId: "Uuid"
    origin: str
    expiresAt: "Timestamp"


class SiteInterestRequest(TypedDict):
    kind: Literal["runway", "pool", "demo", "partners"]
    email: str
    company: NotRequired[str]
    volume: NotRequired[str]
    message: NotRequired[str]
    locale: NotRequired[str]
    source: NotRequired[str]


class SandboxAccount(TypedDict):
    organisationId: "Uuid"
    apiKey: "ApiKeyWithSecret"


class FaucetGrant(TypedDict):
    wallet: "Address"
    usdc: "Amount"
    eurc: "Amount"
    submitted: List["TxHash"]
    nextAvailableAt: "Timestamp"


class SandboxPartnerRequest(TypedDict):
    payout: NotRequired["Address"]


class SandboxPartner(TypedDict):
    partnerId: str
    payout: "Address"
    active: bool
    submitted: List["TxHash"]


class Scenario(TypedDict):
    id: "Uuid"
    type: Literal["rate_move"]
    bps: int
    expiresAt: "Timestamp"
    createdAt: "Timestamp"

HedgeRuleStatus = Literal["active", "paused", "archived"]

HedgeCadence = Union[Dict[str, Any], Dict[str, Any], Dict[str, Any]]

HedgeRuleName = str


class HedgeRuleRequest(TypedDict):
    customerId: "Uuid"
    name: "HedgeRuleName"
    pair: "Pair"
    side: "Side"
    amount: "Amount"
    amountCurrency: Literal["USDC", "EURC"]
    hedgeBps: int
    cadence: "HedgeCadence"
    tenorSeconds: int
    execution: NotRequired[Literal["managed", "notify"]]
    maxPerRunUsdc: NotRequired["Amount"]


class HedgeRuleUpdate(TypedDict):
    status: NotRequired[Literal["active", "paused"]]
    name: NotRequired["HedgeRuleName"]
    amount: NotRequired["Amount"]
    hedgeBps: NotRequired[int]
    maxPerRunUsdc: NotRequired[Union["Amount", None]]


class HedgeRule(TypedDict):
    id: "Uuid"
    mode: "Mode"
    customerId: "Uuid"
    name: "HedgeRuleName"
    pair: "Pair"
    side: "Side"
    amount: "Amount"
    amountCurrency: Literal["USDC", "EURC"]
    hedgeBps: int
    cadence: "HedgeCadence"
    tenorSeconds: int
    execution: Literal["managed", "notify"]
    maxPerRunUsdc: Union["Amount", None]
    status: "HedgeRuleStatus"
    nextPaymentAt: Union["Timestamp", None]
    nextRunAt: Union["Timestamp", None]
    createdAt: "Timestamp"
    updatedAt: "Timestamp"


class HedgeRuleRun(TypedDict):
    """One payment a rule reached. `outcome`: `running` (in progress, or waiting to be tried again), `ok` (locked, or for `notify` rules the event sent), `refused` (a refusal, recorded and not retried: `errorCode` is the API error code, or `MISSED` for a payment due while the scheduler was down, or `RULE_PAUSED`) or `failed` (the chain refused, or tries ran out)."""

    id: "Uuid"
    ruleId: "Uuid"
    mode: "Mode"
    customerId: "Uuid"
    pair: "Pair"
    side: "Side"
    paymentAt: "Timestamp"
    scheduledAt: "Timestamp"
    firedAt: "Timestamp"
    finishedAt: Union["Timestamp", None]
    trigger: Literal["schedule", "sandbox"]
    outcome: Literal["running", "ok", "refused", "failed"]
    attempts: int
    targetAmount: "Amount"
    amountCurrency: Literal["USDC", "EURC"]
    usdcNotional: Union["Amount", None]
    capped: bool
    quoteId: Union["Uuid", None]
    lockId: Union["Uuid", None]
    errorCode: Optional[str]
    reason: Optional[str]
    createdAt: "Timestamp"


class HedgeRuleRunEvent(TypedDict):
    """An event about a hedge rule's run (`hedge_rule.*`)."""

    id: "Uuid"
    type: "EventType"
    mode: "Mode"
    createdAt: "Timestamp"
    data: "HedgeRuleRun"

SignedAmount = str


class SandboxMarketOverlay(TypedDict):
    kind: Literal["move", "shock", "stale"]
    eurMoveBps: int
    rampSeconds: int
    setAt: "Timestamp"
    expiresAt: "Timestamp"
    setBy: str


class SandboxMarket(TypedDict):
    label: str
    pair: "Pair"
    rate: "DecimalString"
    rateScaled: str
    eurUsd: "DecimalString"
    liveEurUsd: "DecimalString"
    source: str
    sourceStatus: Literal["live", "fixed", "degraded"]
    fetchedAt: Union["Timestamp", None]
    shiftBps: int
    stale: bool
    updatedAt: "Timestamp"
    overlay: Union["SandboxMarketOverlay", None]
    venue: Dict[str, Any]
    history: List[Dict[str, Any]]


class SandboxHedge(TypedDict):
    label: str
    market: "SandboxMarket"
    positions: List[Dict[str, Any]]
    orders: List[Dict[str, Any]]


class SandboxPricedMargin(TypedDict):
    fee: "SignedAmount"
    spread: "SignedAmount"
    hedgeCost: "SignedAmount"
    total: "SignedAmount"


SandboxLockHedge = TypedDict(
    "SandboxLockHedge",
    {
        "lockId": "Uuid",
        "onchainId": Optional[str],
        "reference": Optional[str],
        "status": str,
        "side": "Side",
        "usdcNotional": "Amount",
        "eurcAmount": "Amount",
        "rate": "DecimalString",
        "quote": Union[Dict[str, Any], None],
        "openedAt": Union["Timestamp", None],
        "closedAt": Union["Timestamp", None],
        "entryRate": Union["DecimalString", None],
        "entryMid": Union["DecimalString", None],
        "exitRate": Union["DecimalString", None],
        "markMid": "DecimalString",
        "basis": Literal["settled", "mark", "pending"],
        "fee": "SignedAmount",
        "lockPnl": "SignedAmount",
        "hedgePnl": "SignedAmount",
        "venueFees": "SignedAmount",
        "funding": "SignedAmount",
        "net": "SignedAmount",
        "pricedMargin": Union["SandboxPricedMargin", None],
        "deviation": Union["SignedAmount", None],
        "deviationBps": Optional[float],
        "tolerance": "Amount",
        "pass": Optional[bool],
    },
)


class SandboxHedgeReport(TypedDict):
    label: str
    toleranceBps: int
    locks: List["SandboxLockHedge"]
    summary: Dict[str, Any]

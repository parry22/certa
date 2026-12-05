"""Errors from the WeaveOS API, or from reaching it."""

from __future__ import annotations

from typing import Any

import httpx


class WeaveOSError(Exception):
    """status is 0 when the API was not reached or a wait timed out.

    code is the API's error code (QUOTE_EXPIRED, KYB_REQUIRED...) or NETWORK_ERROR / TIMEOUT.
    Quote request_id when you contact us.
    """

    def __init__(
        self,
        status: int,
        code: str,
        message: str,
        *,
        field: str | None = None,
        docs_url: str | None = None,
        request_id: str | None = None,
        detail: dict[str, Any] | None = None,
    ) -> None:
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message
        self.field = field
        self.docs_url = docs_url
        self.request_id = request_id
        self.detail = detail

    def __repr__(self) -> str:
        return f"WeaveOSError(status={self.status}, code={self.code!r}, message={self.message!r})"

    @classmethod
    def from_response(cls, res: httpx.Response) -> WeaveOSError:
        try:
            b = res.json()
            if isinstance(b, dict) and isinstance(b.get("code"), str):
                return cls(
                    res.status_code,
                    b["code"],
                    str(b.get("message", "")),
                    field=b.get("field"),
                    docs_url=b.get("docsUrl"),
                    request_id=b.get("requestId"),
                    detail=b.get("detail"),
                )
        except ValueError:
            pass
        code = "INTERNAL" if res.status_code >= 500 else "HTTP_ERROR"
        return cls(res.status_code, code, f"HTTP {res.status_code}: {res.text[:200]}")

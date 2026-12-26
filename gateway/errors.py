"""API errors in the OpenAI format, so existing SDKs understand them."""

from __future__ import annotations

from typing import Any


class APIError(Exception):
    def __init__(
        self, status: int, code: str, message: str, headers: dict[str, str] | None = None
    ) -> None:
        super().__init__(message)
        self.status, self.code, self.message = status, code, message
        self.headers = headers or {}


def error_body(status: int, code: str, message: str) -> dict[str, Any]:
    kind = "invalid_request_error" if status < 500 and status != 429 else code
    return {"error": {"message": message, "type": kind, "param": None, "code": code}}

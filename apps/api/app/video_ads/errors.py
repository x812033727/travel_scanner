"""Domain error type for Google Ads automation services."""

from __future__ import annotations


class AdsRefused(Exception):
    def __init__(self, status: int, code: str, detail: str) -> None:
        super().__init__(detail)
        self.status = status
        self.code = code
        self.detail = detail

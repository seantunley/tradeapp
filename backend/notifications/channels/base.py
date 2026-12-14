"""What every channel adapter takes and returns (docs/architecture/notifications-architecture.md, sections 3 and 9).

An adapter sends one message and answers with an Outcome, or raises one of four typed failures. Each failure carries a
fixed reason code, never the provider's own text, so nothing a server says reaches the log, the cockpit or a dealer.

- NotSubmitted: the provider certainly does not have the message. Safe to retry on the same account.
- ConfigError: not submitted, and it will not fix itself (wrong password, bad certificate, sender refused). The
  provider is suspended until an admin corrects it; retrying could get the mailbox locked.
- Refused: the provider refused this message for good (recipient refused, invalid number). Never retried.
- Uncertain: the provider may have the message. Held for an admin; never resent automatically.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Optional


@dataclass(frozen=True)
class Message:
    delivery_id: str
    to: str
    text: str
    subject: str = ""
    html: Optional[str] = None


@dataclass(frozen=True)
class Outcome:
    provider_message_id: Optional[str] = None
    units: Optional[int] = None  # SMS segments charged, when the provider says


class SendFailure(Exception):
    kind = "failure"

    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


class NotSubmitted(SendFailure):
    kind = "not_submitted"


class ConfigError(SendFailure):
    kind = "config"


class Refused(SendFailure):
    kind = "refused"


class Uncertain(SendFailure):
    kind = "uncertain"

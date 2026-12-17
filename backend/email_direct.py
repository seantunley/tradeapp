"""
Send email through Resend (https://resend.com) with your own account.

Switched on by both of these in backend/.env:
    RESEND_API_KEY      from https://resend.com/api-keys
    EMAIL_FROM_ADDRESS  an address on a domain verified in Resend, e.g. noreply@tradeapp.co.za
When they're absent, emails are skipped with a log line.
"""
from __future__ import annotations

import logging
import os

import httpx

logger = logging.getLogger(__name__)


def resend_configured() -> bool:
    return bool(os.environ.get("RESEND_API_KEY", "").strip() and os.environ.get("EMAIL_FROM_ADDRESS", "").strip())


async def send_via_resend(*, to: str, subject: str, html: str, from_name: str, idempotency_key: str | None = None) -> bool:
    """True on success. One recipient, HTML body, no attachments."""
    try:
        async with httpx.AsyncClient(timeout=15) as client:
            resp = await client.post(
                "https://api.resend.com/emails",
                headers={"Authorization": f"Bearer {os.environ['RESEND_API_KEY'].strip()}",
                         **({"Idempotency-Key": idempotency_key} if idempotency_key else {})},
                json={
                    "from": f"{from_name} <{os.environ['EMAIL_FROM_ADDRESS'].strip()}>",
                    "to": [to],
                    "subject": subject,
                    "html": html,
                },
            )
        if resp.status_code >= 400:
            logger.warning("Resend send failed: status=%s", resp.status_code)
            return False
        return True
    except Exception as e:
        logger.warning("Resend send failed: %s", type(e).__name__)
        return False

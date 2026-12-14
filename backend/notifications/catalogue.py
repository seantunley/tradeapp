"""The events the notification layer knows (#866). Stage 1 has one: the cockpit's test message. Each producer
migrated in later stages adds its event here, with its audience, channels, priority, expiry and wording.

Wording rules apply to every template (CLAUDE.md): no AI wording and no supplier names in anything a dealer reads.
Templates take only the variables listed for them, substituted as plain text (never code, never HTML from data).
"""
from __future__ import annotations

import html
from string import Formatter

EVENTS = {
    "admin_test": {
        "channels": ("email", "sms"),
        "required": True,  # sent even with the channel switched off: proving the settings comes before switching on
        "expires_s": 3600,
        "variables": ("name",),
        "email": {"subject": "TradeAPP test email",
                  "text": "Hello {name},\n\nThis is a test from the TradeAPP cockpit. Your outgoing mail settings work.\n\nNo reply is needed."},
        "sms": {"text": "TradeAPP test message. Your SMS settings work. No reply needed."},
    },
}


class TemplateError(ValueError):
    pass


def render(event: str, channel: str, data: dict) -> dict:
    """{"subject", "text", "html"} for email, {"text"} for SMS. Unknown variables are refused, missing ones blank."""
    spec = EVENTS[event]
    template = spec[channel]
    allowed = set(spec.get("variables", ()))
    values = {k: str(data.get(k, ""))[:200] for k in allowed}
    out = {}
    for part, text in template.items():
        for _, name, _, _ in Formatter().parse(text):
            if name is not None and name not in allowed:
                raise TemplateError(f"{event}/{channel}: unknown variable {name!r}")
        out[part] = text.format_map(values)
    if channel == "email":
        escaped = {k: html.escape(v) for k, v in values.items()}
        body = template["text"].format_map(escaped).replace("\n", "<br>")
        out["html"] = f"<p>{body}</p>"
        out["subject"] = out["subject"].replace("\r", " ").replace("\n", " ")
    return out

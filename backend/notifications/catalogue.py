"""The events the notification layer knows (#866, #1130). Each event names its channels, expiry, the variables its
wording may use, and its wording per channel. Email wording is plain text: render() escapes it and puts it in the one
branded layout (notifications/layout.py), so no template and no data can add markup.

Wording rules apply to every template (CLAUDE.md): no AI wording and no supplier names in anything a dealer reads.
Templates take only the variables listed for them, substituted as plain text (never code, never HTML from data).

An email may have one button. Its address is never stored with the message: `link` names how the sender makes it
when the message goes out (see dispatch), so the queue never holds a live link.
"""
from __future__ import annotations

from string import Formatter

from notifications import layout

DAY = 86400
WELCOME_LINK_S = 3 * DAY  # the welcome email's set-password link; after that, Forgot password on the sign-in page

EVENTS = {
    "admin_test": {
        "channels": ("email", "sms"),
        "required": True,  # sent even with the channel switched off: proving the settings comes before switching on
        "expires_s": 3600,
        "variables": ("name",),
        "email": {"subject": "TradeAPP test email",
                  "heading": "Test email",
                  "text": "Hello {name},\n\nThis is a test from the TradeAPP cockpit. Your outgoing mail settings work.\n\nNo reply is needed."},
        "sms": {"text": "TradeAPP test message. Your SMS settings work. No reply needed."},
    },
    "dealer_welcome": {
        # Accepting an application (routes/onboarding.py). The account's password is unknown to everyone until the
        # dealer chooses one with this link.
        "channels": ("email",),
        "expires_s": WELCOME_LINK_S,
        "variables": ("name", "dealership"),
        "link": "password_setup",
        "email": {"subject": "Welcome to TradeAPP",
                  "heading": "Welcome to TradeAPP",
                  "text": "Hello {name},\n\nYour application for {dealership} has been accepted and your TradeAPP "
                          "account is ready.\n\nChoose your password to sign in. The link works once and lasts 3 days. "
                          "If it has run out, use Forgot password on the sign-in page.",
                  "button": "Choose your password",
                  "footer": "You are receiving this because you applied to join TradeAPP."},
    },
    "application_declined": {
        # Declining an application. The admin's reason stays internal (owner, 15 Dec 2026, #1130). The applicant has
        # no account, so the recipient is the application itself.
        "channels": ("email",),
        "expires_s": 3 * DAY,
        "variables": ("name", "dealership"),
        "email": {"subject": "Your TradeAPP application",
                  "heading": "About your application",
                  "text": "Hello {name},\n\nThank you for applying to join TradeAPP with {dealership}. We are not able "
                          "to accept the application at this time.\n\nIf you have any questions, please contact "
                          "TradeAPP support.",
                  "footer": "You are receiving this because you applied to join TradeAPP."},
    },
}

# Template parts that are not wording to fill in.
_FIXED = ("button", "footer")


class TemplateError(ValueError):
    pass


def render(event: str, channel: str, data: dict) -> dict:
    """{"subject", "text", "html"} for email, {"text"} for SMS. Unknown variables are refused, missing ones blank.
    `data["link"]` is the button's address, added by the sender at send time for an event with a `link`."""
    spec = EVENTS[event]
    template = spec[channel]
    allowed = set(spec.get("variables", ()))
    values = {k: str(data.get(k, ""))[:200] for k in allowed}
    out = {}
    for part, text in template.items():
        if part in _FIXED:
            continue
        for _, name, _, _ in Formatter().parse(text):
            if name is not None and name not in allowed:
                raise TemplateError(f"{event}/{channel}: unknown variable {name!r}")
        out[part] = text.format_map(values)
    if channel == "email":
        out["subject"] = out["subject"].replace("\r", " ").replace("\n", " ")
        heading = out.pop("heading", "") or out["subject"]
        link = str(data.get("link") or "")
        button = (template["button"], link) if spec.get("link") and template.get("button") and link else None
        footer = template.get("footer", "")
        body = out["text"]
        out["html"] = layout.wrap(heading=heading, body_html=layout.paragraphs(body), button=button, footer=footer)
        out["text"] = "\n\n".join(filter(None, (body, f"{button[0]}: {link}" if button else "", footer)))
    return out

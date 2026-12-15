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

# Cars and covers (#1130 part C). Sent beside the existing app push, by email, to dealers. `pref` names the dealer's
# existing on/off switch (Profile, Notifications): an explicit off stops the email too. The button opens the car in
# the app ("app" link: the configured https app address plus `path`, which is never a secret).
_COVER_FOOTER = "You can switch these emails off in TradeAPP under Profile, Notifications."
_AGENT_FOOTER = "You are receiving this because you gave a cover on TradeAPP."
EVENTS.update({
    "cover_offer_received": {
        "channels": ("email",), "expires_s": 2 * DAY, "pref": "cover_offer_received", "link": "app",
        "variables": ("name", "who", "amount", "car"),
        "email": {"subject": "New cover on {car}", "heading": "New cover on your car",
                  "text": "Hello {name},\n\n{who} gave a cover of {amount} on {car}.",
                  "button": "Open the car", "footer": _COVER_FOOTER},
    },
    "cover_changed": {
        "channels": ("email",), "expires_s": 2 * DAY, "pref": "cover_offer_received", "link": "app",
        "variables": ("name", "who", "was", "amount", "car", "direction"),
        "email": {"subject": "Cover {direction} on {car}", "heading": "A cover changed",
                  "text": "Hello {name},\n\n{who} changed their cover on {car} from {was} to {amount}.",
                  "button": "Open the car", "footer": _COVER_FOOTER},
    },
    "cover_won": {
        "channels": ("email",), "expires_s": 2 * DAY, "link": "app",
        "variables": ("name", "amount", "car"),
        "email": {"subject": "Your cover was accepted: {car}", "heading": "Your cover was accepted",
                  "text": "Hello {name},\n\n{car} is yours at {amount}. Call the dealer to arrange it.",
                  "button": "Open the car", "footer": _AGENT_FOOTER},
    },
    "cover_declined": {
        "channels": ("email",), "expires_s": 2 * DAY, "link": "app",
        "variables": ("name", "amount", "car", "next"),
        "email": {"subject": "Your cover was declined: {car}", "heading": "Your cover was declined",
                  "text": "Hello {name},\n\nYour cover of {amount} on {car} was declined. {next}",
                  "button": "Open the car", "footer": _AGENT_FOOTER},
    },
    "cover_cancelled_condition": {
        "channels": ("email",), "expires_s": 2 * DAY, "link": "app",
        "variables": ("name", "amount", "car", "change"),
        # {change}: "condition" (condition, recon or panels) or "details" (edited and loaded again, #1117)
        "email": {"subject": "Vehicle {change} changed: {car}", "heading": "The car changed after you covered it",
                  "text": "Hello {name},\n\n{car} changed after you covered it. Your cover of {amount} has been "
                          "cancelled. Check the vehicle again before giving a new cover.",
                  "button": "Review the car", "footer": _AGENT_FOOTER},
    },
    # The day before a car leaves the live feed (notifications/feed_ending.py). Covers have no timer (#454), so
    # this speaks of the car's place in the feed, never of covers expiring.
    "feed_ending": {
        "channels": ("email",), "expires_s": DAY, "pref": "feed_ending", "link": "app", "recheck": "feed_ending",
        "variables": ("name", "car", "until", "covers"),
        "email": {"subject": "{car} leaves the live feed soon", "heading": "Your car leaves the live feed soon",
                  "text": "Hello {name},\n\n{car} is in the live feed until {until}. {covers}\n\nAfter that it "
                          "takes no new covers. The covers it already has stay valid, and you can still sell to any "
                          "of them or record the outcome.",
                  "button": "Open the car", "footer": _COVER_FOOTER},
    },
})

# Trading news: the car, the amounts and the other dealer. Every one names the dealership it is about, and its
# recipient must still reach that dealership when it is queued and when it is sent (recipients.reaches). One
# without that binding is never queued, and never sent (re-review of PR 1138).
TRADING = ("cover_offer_received", "cover_changed", "cover_declined", "cover_won", "cover_cancelled_condition",
           "feed_ending")
for _event in TRADING:
    EVENTS[_event]["scoped"] = True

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

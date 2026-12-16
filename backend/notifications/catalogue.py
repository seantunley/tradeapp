"""The events the notification layer knows (#866, #1130). Each event names its channels, expiry, the variables its
wording may use, and its wording per channel. Email wording is plain text: render() escapes it and puts it in the one
branded layout (notifications/layout.py), so no template and no data can add markup.

Wording rules apply to every template (CLAUDE.md): no AI wording and no supplier names in anything a dealer reads.
Templates take only the variables listed for them, substituted as plain text (never code, never HTML from data).

An email may have one button. Its address is never stored with the message: `link` names how the sender makes it
when the message goes out (see dispatch), so the queue never holds a live link.
"""
from __future__ import annotations

import re
from string import Formatter
from typing import Optional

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
                          "account is ready.\n\nChoose your password to sign in.",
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
    # The applicant's receipt when an application or request is sent (#727): the short reference, no other detail.
    "application_received": {
        "channels": ("email",),
        "expires_s": 3 * DAY,
        "variables": ("name", "dealership", "reference"),
        "email": {"subject": "We have your TradeAPP application",
                  "heading": "Application received",
                  "text": "Hello {name},\n\nThank you for applying to join TradeAPP with {dealership}. We have your "
                          "application and will review it, usually within one working day.\n\nYour reference is "
                          "{reference}. You don't need to apply again.",
                  "footer": "You are receiving this because you applied to join TradeAPP."},
    },
    # An admin marked the application "Needs information" (#724). The question is shown on the page the link opens,
    # never in the email.
    "application_needs_info": {
        "channels": ("email",),
        "expires_s": 3 * DAY,
        "variables": ("name", "dealership"),
        "link": "application_reply",
        "email": {"subject": "We need a little more information",
                  "heading": "About your application",
                  "text": "Hello {name},\n\nThank you for applying to join TradeAPP with {dealership}. Before we can "
                          "finish reviewing it, we need a little more information.\n\nOpen the page to see what we "
                          "need and send your answer.",
                  "button": "See what we need",
                  "footer": "You are receiving this because you applied to join TradeAPP."},
    },
    # A link to continue a saved application on another device, asked for from the application (#727).
    "application_resume": {
        "channels": ("email",),
        "expires_s": DAY,
        "variables": ("name",),
        "link": "draft_resume",
        "email": {"subject": "Continue your TradeAPP application",
                  "heading": "Continue your application",
                  "text": "Hello {name},\n\nHere is the link you asked for to continue your TradeAPP application on "
                          "another device.",
                  "button": "Continue your application",
                  "footer": "You are receiving this because you asked for it while applying to join TradeAPP."},
    },
    # A code to confirm the applicant's email address (#727, when ONBOARDING_EMAIL_VERIFICATION is on). The code is
    # made when the email goes out (dispatch); its wording is not editable, so it always carries the code.
    "application_email_code": {
        "channels": ("email",),
        "expires_s": 3600,
        "variables": ("name", "code"),
        "secret": "email_code",
        "email": {"subject": "Your TradeAPP code",
                  "heading": "Confirm your email address",
                  "text": "Hello {name},\n\nYour code to confirm this email address for your TradeAPP application "
                          "is {code}.",
                  "footer": "You are receiving this because you asked for it while applying to join TradeAPP."},
    },
}

# Cars and covers (#1130 part C). Sent beside the existing app push, by email, to dealers. `pref` names the dealer's
# existing on/off switch (Profile, Notifications): an explicit off stops the email too. The button opens the car in
# the app ("app" link: the configured https app address plus `path`, which is never a secret).
_COVER_FOOTER = "You can switch these emails off in TradeAPP under Profile, Notifications."
_AGENT_FOOTER = "You are receiving this because you gave a cover on TradeAPP. You can switch these emails off under Profile, Notifications."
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
        "channels": ("email",), "expires_s": 2 * DAY, "pref": "cover_outcome", "link": "app",
        "variables": ("name", "amount", "car"),
        "email": {"subject": "Your cover was accepted: {car}", "heading": "Your cover was accepted",
                  "text": "Hello {name},\n\n{car} is yours at {amount}. Call the dealer to arrange it.",
                  "button": "Open the car", "footer": _AGENT_FOOTER},
    },
    "cover_declined": {
        "channels": ("email",), "expires_s": 2 * DAY, "pref": "cover_outcome", "link": "app",
        "variables": ("name", "amount", "car", "next"),
        "email": {"subject": "Your cover was declined: {car}", "heading": "Your cover was declined",
                  "text": "Hello {name},\n\nYour cover of {amount} on {car} was declined. {next}",
                  "button": "Open the car", "footer": _AGENT_FOOTER},
    },
    "cover_cancelled_condition": {
        "channels": ("email",), "expires_s": 2 * DAY, "pref": "cover_outcome", "link": "app",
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

# A test of a template's draft (#1130 part D): one message to the admin who asked, in the wording of the event it
# copies (`data["_event"]`, `data["_parts"]`), sent even with the channel off, as admin_test is. Its button goes to the
# app's home page, never to a set-up link or a car.
EVENTS["template_test"] = {"channels": ("email", "sms"), "required": True, "expires_s": 3600, "link": "app",
                           "variables": ()}

# Editing (#1130 part D, owner 15 Dec 2026: wording inside one fixed layout). An admin may change these parts of an
# event's wording in Cockpit > Notifications > Templates; the layout, the footer and the variables an event offers stay
# in code. `label`, `group` and `when` describe the event to the admin; `sample` fills a preview and a test.
EDITABLE = {"email": ("subject", "heading", "text", "button"), "sms": ("text",)}
LIMITS = {"subject": 150, "heading": 150, "text": 3000, "button": 40}
SMS_LIMIT = 300
_COVER_SAMPLE = {"name": "Ann", "who": "Thabo · Sandton Motors", "amount": "R185,000", "car": "2020 VW Polo"}
META = {
    "dealer_welcome": {"group": "Accounts", "label": "Welcome to a new dealer",
                       "when": "An admin accepts an application. The button opens the set-password page.",
                       "sample": {"name": "Thabo", "dealership": "Sandton Motors"}},
    "application_declined": {"group": "Accounts", "label": "Application declined",
                             "when": "An admin declines an application. The admin's reason is never sent.",
                             "sample": {"name": "Thabo", "dealership": "Sandton Motors"}},
    "application_received": {"group": "Accounts", "label": "Application received",
                             "when": "Someone sends an application or an access request. Gives their reference.",
                             "sample": {"name": "Thabo", "dealership": "Sandton Motors", "reference": "AP-1A2B3C4D"}},
    "application_needs_info": {"group": "Accounts", "label": "Application needs information",
                               "when": "An admin asks an applicant for more information. The button opens the "
                                       "question and the answer form; the question itself is never in the email.",
                               "sample": {"name": "Thabo", "dealership": "Sandton Motors"}},
    "application_resume": {"group": "Accounts", "label": "Continue an application elsewhere",
                           "when": "An applicant asks for a link to continue their saved application on another "
                                   "device. The link works once.",
                           "sample": {"name": "Thabo"}},
    "cover_offer_received": {"group": "Covers", "label": "New cover on a dealer's car",
                             "when": "Another dealer gives a cover on the car. Goes to the car's dealer.",
                             "sample": _COVER_SAMPLE},
    "cover_changed": {"group": "Covers", "label": "A cover was raised or reduced",
                      "when": "A covering dealer changes their price. Goes to the car's dealer.",
                      "sample": {**_COVER_SAMPLE, "was": "R180,000", "direction": "raised"}},
    "cover_declined": {"group": "Covers", "label": "Cover declined",
                       "when": "The car's dealer declines a cover. Goes to the covering dealer.",
                       "sample": {**_COVER_SAMPLE, "next": "You can give another price while it's in the live feed."}},
    "cover_won": {"group": "Covers", "label": "Cover accepted",
                  "when": "The car's dealer sells to this cover. Goes to the covering dealer.",
                  "sample": _COVER_SAMPLE},
    "cover_cancelled_condition": {"group": "Covers", "label": "Cover cancelled after a condition change",
                                  "when": "The car's dealer confirms a material condition change. Goes to the "
                                          "covering dealer.",
                                  "sample": {**_COVER_SAMPLE, "change": "condition"}},
    "feed_ending": {"group": "Cars", "label": "Car leaving the live feed",
                    "when": "The day before a car leaves the live feed. Goes to the car's dealer.",
                    "sample": {"name": "Ann", "car": "2020 VW Polo", "until": "Wednesday 16 December at 14:00",
                               "covers": "It has 2 active covers."}},
}

# The wording rules (CLAUDE.md): nothing a dealer reads mentions AI or names a data supplier. Matched as whole words,
# ignoring case. TransUnion and NaTIS may be named; "TU" may not.
BANNED = ("AI", "ChatGPT", "OpenAI", "Gemini", "prompt", "generated", "OutVIN", "Kredo", "CarTrust", "Bimmervin",
          "mbtools", "JLR OSH", "OSH", "TU", "LLM", "GPT")
_BANNED_RE = re.compile(r"\b(" + "|".join(re.escape(w) for w in BANNED) + r")\b", re.IGNORECASE)


class TemplateError(ValueError):
    pass


def editable(event: str) -> bool:
    return event in META


def parts_for(event: str, channel: str) -> tuple:
    """The parts an admin may change for this event and channel. No button on an email without one; and a set-up
    link's button stays the code's (PR 1139 review): it opens a password page, so its label is not wording to vary."""
    link = EVENTS[event].get("link")
    return tuple(p for p in EDITABLE.get(channel, ()) if p != "button" or (link and link != "password_setup"))


# The applicant's one-time links and code (#724, #727): how long each lasts, and what to do if it wasn't you. Fixed,
# like the set-up link's, because the lifetimes are the code's (core/onboarding).
NOTICES = {
    "application_needs_info": "This link lasts 14 days and works until you send your answer. If you did not apply to "
                              "join TradeAPP, you can ignore this email.",
    "application_resume": "This link works once and lasts 24 hours. Opening it moves your application to that device, "
                          "so the one you started on stops showing it. If you did not ask for this, you can ignore "
                          "this email.",
    "application_email_code": "The code lasts 15 minutes. Never share it. If you did not ask for it, you can ignore "
                              "this email.",
}


def notice(event: str) -> str:
    """Fixed wording added after the message, which no admin can edit or remove: the set-up link's real lifetime and
    what to do when it has run out (PR 1139 review). Empty for other events."""
    if event in NOTICES:
        return NOTICES[event]
    if EVENTS[event].get("link") != "password_setup":
        return ""
    days = EVENTS[event]["expires_s"] // DAY
    return (f"This link works once and lasts {days} day{'s' if days != 1 else ''}. If it has run out, use Forgot "
            "password on the sign-in page. If you did not apply to join TradeAPP, you can ignore this email.")


def wording(event: str, channel: str, parts: Optional[dict] = None) -> dict:
    """The event's wording for this channel: the code's, with an admin's published (or draft) parts over it."""
    base = dict(EVENTS[event][channel])
    for part in parts_for(event, channel):
        if parts and isinstance(parts.get(part), str):
            base[part] = parts[part]
    return base


def lint(event: str, channel: str, parts: dict) -> list:
    """What stops these parts being saved or published, as plain sentences for the admin. Empty means fine."""
    spec = EVENTS[event]
    allowed = set(spec.get("variables", ()))
    problems = []
    for part in EDITABLE.get(channel, ()):
        text = parts.get(part)
        label = "Message" if part == "text" else part.capitalize()
        if part not in parts_for(event, channel):
            if part == "button" and text and not spec.get("link"):
                problems.append("This email has no button.")
            elif text and text != EVENTS[event][channel].get(part, ""):
                problems.append(f"{label} of this email can't be changed.")
            continue
        if not isinstance(text, str) or not text.strip():
            problems.append(f"{label} is empty.")
            continue
        limit = SMS_LIMIT if channel == "sms" else LIMITS[part]
        if len(text) > limit:
            problems.append(f"{label} is longer than {limit} characters.")
        if part in ("subject", "heading", "button") and ("\n" in text or "\r" in text):
            problems.append(f"{label} must be one line.")
        try:
            fields = list(Formatter().parse(text))
        except ValueError:
            problems.append(f"{label} has a brace without its pair. Use {{name}} for a value, as shown.")
            continue
        for _, name, spec_, conv in fields:
            if name is None:
                continue
            if part == "button":  # the label is shown as written, never filled in (render keeps it fixed)
                problems.append("Button can't use values such as {" + name + "}. Write the label as it should read.")
                continue
            if name not in allowed or spec_ or conv:
                shown = "{" + name + "}" if name else "{}"
                problems.append(f"{label} uses {shown}, which this message doesn't have. It can use: "
                                + (", ".join("{" + v + "}" for v in spec.get("variables", ())) or "no values") + ".")
        for word in sorted({m.group(1) for m in _BANNED_RE.finditer(text)}):
            problems.append(f"{label} says \"{word}\". Dealers never see AI wording or data-supplier names.")
    return problems


def render(event: str, channel: str, data: dict, parts: Optional[dict] = None) -> dict:
    """{"subject", "text", "html"} for email, {"text"} for SMS, in the event's wording (`parts`: an admin's published
    or draft wording over the code's). Unknown variables, format specs and conversions are refused, missing values
    blank. `data["link"]` is the button's address, added by the sender at send time for an event with a `link`."""
    spec = EVENTS[event]
    template = wording(event, channel, parts)
    allowed = set(spec.get("variables", ()))
    values = {k: str(data.get(k, ""))[:200] for k in allowed}
    out = {}
    for part, text in template.items():
        if part in _FIXED:
            continue
        for _, name, fmt, conv in Formatter().parse(text):
            if name is not None and (name not in allowed or fmt or conv):
                raise TemplateError(f"{event}/{channel}: unknown variable {name!r}")
        out[part] = text.format_map(values)
    if channel == "email":
        out["subject"] = out["subject"].replace("\r", " ").replace("\n", " ")
        heading = out.pop("heading", "") or out["subject"]
        link = str(data.get("link") or "")
        button = (template["button"], link) if spec.get("link") and template.get("button") and link else None
        footer = template.get("footer", "")
        body = "\n\n".join(filter(None, (out["text"], notice(event))))
        out["html"] = layout.wrap(heading=heading, body_html=layout.paragraphs(body), button=button, footer=footer)
        out["text"] = "\n\n".join(filter(None, (body, f"{button[0]}: {link}" if button else "", footer)))
    return out


# Template parts that are not wording to fill in.
_FIXED = ("button", "footer")

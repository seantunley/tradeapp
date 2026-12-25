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
        "email": {"subject": "TradeApp test email",
                  "heading": "Test email",
                  "text": "Hello {name},\n\nThis message confirms that TradeApp can send email using your current "
                          "settings.\n\nNo further action is needed."},
        "sms": {"text": "TradeApp test message. Your SMS settings work. No reply needed."},
    },
    "dealer_welcome": {
        # Accepting an application (routes/onboarding.py). The account's password is unknown to everyone until the
        # dealer chooses one with this link.
        "channels": ("email",),
        "expires_s": WELCOME_LINK_S,
        "variables": ("name", "dealership"),
        "link": "password_setup",
        "email": {"subject": "Welcome to TradeApp",
                  "heading": "Welcome to TradeApp",
                  "text": "Hello {name},\n\nWe’ve approved your application for {dealership}. Your TradeApp account "
                          "is ready.\n\nChoose a password to sign in for the first time.",
                  "button": "Choose your password",
                  "footer": "You are receiving this because you applied to join TradeApp."},
    },
    "application_declined": {
        # Declining an application. The admin's reason stays internal (owner, 15 Dec 2026, #1130). The applicant has
        # no account, so the recipient is the application itself.
        "channels": ("email",),
        "expires_s": 3 * DAY,
        "variables": ("name", "dealership"),
        "email": {"subject": "Your TradeApp application",
                  "heading": "An update on your application",
                  "text": "Hello {name},\n\nThank you for applying on behalf of {dealership}. We’re unable to approve "
                          "your application at this time.\n\nIf you have questions, please contact TradeApp support.",
                  "footer": "You are receiving this because you applied to join TradeApp."},
    },
    # The applicant's receipt when an application or request is sent (#727): the short reference, no other detail.
    "application_received": {
        "channels": ("email",),
        "expires_s": 3 * DAY,
        "variables": ("name", "dealership", "reference"),
        "email": {"subject": "We have your TradeApp application",
                  "heading": "We’ve received your application",
                  "text": "Hello {name},\n\nThank you for applying on behalf of {dealership}. We’ll review your "
                          "application, usually within one working day.\n\nApplication reference · "
                          "{reference}\n\nKeep this reference for your records. You don’t need to apply again.",
                  "footer": "You are receiving this because you applied to join TradeApp."},
    },
    # An admin marked the application "Needs information" (#724). The question is shown on the page the link opens,
    # never in the email.
    "application_needs_info": {
        "channels": ("email",),
        "expires_s": 3 * DAY,
        "variables": ("name", "dealership"),
        "link": "application_reply",
        "email": {"subject": "We need a little more information",
                  "heading": "We need your reply",
                  "text": "Hello {name},\n\nWe have a question about the application for {dealership}.\n\nOpen your "
                          "application to read the question and reply so we can finish our review.",
                  "button": "Review and reply",
                  "footer": "You are receiving this because you applied to join TradeApp."},
    },
    # A link to continue a saved application on another device, asked for from the application (#727).
    "application_resume": {
        "channels": ("email",),
        "expires_s": DAY,
        "variables": ("name",),
        "link": "draft_resume",
        "email": {"subject": "Continue your TradeApp application",
                  "heading": "Continue your application",
                  "text": "Hello {name},\n\nYou asked to continue your TradeApp application on another "
                          "device.\n\nOpen this link on the device you want to use.",
                  "button": "Continue your application",
                  "footer": "You are receiving this because you asked for it while applying to join TradeApp."},
    },
    # A code to confirm the applicant's email address (#727, when ONBOARDING_EMAIL_VERIFICATION is on). The code is
    # made when the email goes out (dispatch); its wording is not editable, so it always carries the code.
    "application_email_code": {
        "channels": ("email",),
        "expires_s": 3600,
        "variables": ("name", "code"),
        "secret": "email_code",
        "email": {"subject": "Your TradeApp code",
                  "heading": "Confirm your email address",
                  "text": "Hello {name},\n\nEnter this code in your TradeApp application to confirm your email "
                          "address.\n\nYour code is {code}.",
                  "footer": "You are receiving this because you asked for it while applying to join TradeApp."},
    },
}

# Cars and covers (#1130 part C). Sent beside the existing app push, by email, to dealers. `pref` names the dealer's
# existing on/off switch (Profile, Notifications): an explicit off stops the email too. The button opens the car in
# the app ("app" link: the configured https app address plus `path`, which is never a secret).
_COVER_FOOTER = "Manage these emails in TradeApp under Profile → Notifications."
_AGENT_FOOTER = "You received this because you gave cover on TradeApp. Manage these emails in Profile → Notifications."
EVENTS.update({
    "cover_offer_received": {
        "channels": ("email",), "expires_s": 2 * DAY, "pref": "cover_offer_received", "link": "app",
        "variables": ("name", "who", "amount", "car"),
        "email": {"subject": "New cover on {car}", "heading": "You’ve received a new cover",
                  "text": "Hello {name},\n\n{who} gave cover on your vehicle.\n\n{car}\nNew cover · {amount}\n\nOpen "
                          "the vehicle to review the cover.",
                  "button": "Open the car", "footer": _COVER_FOOTER},
    },
    "cover_changed": {
        "channels": ("email",), "expires_s": 2 * DAY, "pref": "cover_offer_received", "link": "app",
        "variables": ("name", "who", "was", "amount", "car", "direction"),
        "email": {"subject": "Cover {direction} on {car}", "heading": "A dealer updated their cover",
                  "text": "Hello {name},\n\n{who} changed their cover on {car} from {was} to {amount}.\n\nReview the "
                          "new amount before deciding on the sale.",
                  "button": "Open the car", "footer": _COVER_FOOTER},
    },
    "cover_won": {
        "channels": ("email",), "expires_s": 2 * DAY, "pref": "cover_accepted", "link": "app",
        "variables": ("name", "amount", "car"),
        "email": {"subject": "Your cover was accepted: {car}", "heading": "Your cover was accepted",
                  "text": "Hello {name},\n\nThe dealer accepted your cover.\n\n{car}\nAccepted cover · "
                          "{amount}\n\nContact the dealer to arrange the handover.",
                  "button": "Open the car", "footer": _AGENT_FOOTER},
    },
    "cover_declined": {
        "channels": ("email",), "expires_s": 2 * DAY, "pref": "cover_lost", "link": "app",
        "variables": ("name", "amount", "car", "next"),
        "email": {"subject": "Your cover was declined: {car}", "heading": "Your cover was declined",
                  "text": "Hello {name},\n\nThe dealer declined your cover.\n\n{car}\nDeclined cover · "
                          "{amount}\n\n{next}",
                  "button": "Open the car", "footer": _AGENT_FOOTER},
    },
    "cover_cancelled_condition": {
        "channels": ("email",), "expires_s": 2 * DAY, "pref": "cover_lost", "link": "app",
        "variables": ("name", "amount", "car", "change"),
        # {change}: "condition" (condition, recon or panels) or "details" (edited and loaded again, #1117)
        "email": {"subject": "Cover cancelled for {car}", "heading": "Your cover was cancelled",
                  "text": "Hello {name},\n\nThe dealer updated the vehicle’s {change} after you gave cover.\n\n"
                          "{car}\nCancelled cover · {amount}\n\nCheck the changes before giving a new cover.",
                  "button": "Review vehicle", "footer": _AGENT_FOOTER},
    },
    # A car loaded unseen was completed after its deal (#1533). Goes to the dealers whose covers stood until the deal.
    "cover_completed": {
        "channels": ("email",), "expires_s": 2 * DAY, "pref": "cover_completed", "link": "app",
        "variables": ("name", "car"),
        "email": {"subject": "Condition added: {car}", "heading": "The vehicle’s condition was added",
                  "text": "Hello {name},\n\nYou gave cover on this vehicle before its dealer had seen it. The dealer has now "
                          "added its condition and recon.\n\n{car}\n\nThe deal has not changed.",
                  "button": "Open the car", "footer": _AGENT_FOOTER},
    },
    # The day before a car leaves the live feed (notifications/feed_ending.py). Covers have no timer (#454), so
    # this speaks of the car's place in the feed, never of covers expiring.
    "feed_ending": {
        "channels": ("email",), "expires_s": DAY, "pref": "feed_ending", "link": "app", "recheck": "feed_ending",
        "variables": ("name", "car", "until", "covers"),
        "email": {"subject": "{car} closes for covers soon", "heading": "Your car closes for covers soon",
                  "text": "Hello {name},\n\n{car} will stop receiving new covers soon.\n\nOpen for "
                          "covers until {until}\n\n{covers} Existing covers stay valid. You can still accept one or "
                          "record the outcome.",
                  "button": "Open the car", "footer": _COVER_FOOTER},
    },
})

# Trading news: the car, the amounts and the other dealer. Every one names the dealership it is about, and its
# recipient must still reach that dealership when it is queued and when it is sent (recipients.reaches). One
# without that binding is never queued, and never sent (re-review of PR 1138).
TRADING = ("cover_offer_received", "cover_changed", "cover_declined", "cover_won", "cover_cancelled_condition",
           "cover_completed", "feed_ending")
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
                       "sample": {**_COVER_SAMPLE, "next": "You can give another price while it's open for covers."}},
    "cover_won": {"group": "Covers", "label": "Cover accepted",
                  "when": "The car's dealer sells to this cover. Goes to the covering dealer.",
                  "sample": _COVER_SAMPLE},
    "cover_cancelled_condition": {"group": "Covers", "label": "Cover cancelled after a condition change",
                                  "when": "The car's dealer confirms a material condition change. Goes to the "
                                          "covering dealer.",
                                  "sample": {**_COVER_SAMPLE, "change": "condition"}},
    "cover_completed": {"group": "Covers", "label": "Condition added after the deal",
                        "when": "A dealer adds the condition and recon of a car loaded unseen, once its deal is done. "
                                "Goes to the dealers who covered it.",
                        "sample": _COVER_SAMPLE},
    "feed_ending": {"group": "Cars", "label": "Car closing for covers",
                    "when": "The day before a car closes for covers. Goes to the car's dealer.",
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
                              "join TradeApp, you can ignore this email.",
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
            "password on the sign-in page. If you did not apply to join TradeApp, you can ignore this email.")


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


# Only the default wording has a separate summary paragraph. Custom wording always stays intact.
_HIGHLIGHT = {"application_received", "application_email_code", "cover_offer_received", "cover_won",
              "cover_declined", "cover_cancelled_condition", "cover_completed", "feed_ending"}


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
        advice = notice(event)
        highlight = ""
        if template["text"] == spec["email"]["text"] and event in _HIGHLIGHT:
            _, _, details, *_ = template["text"].split("\n\n")
            highlight = details.format_map(values)
        out["html"] = layout.wrap(heading=heading, body_html=layout.paragraphs(out["text"], highlight=highlight),
                                  category=META.get(event, {}).get("group", "Account"), notice=advice,
                                  button=button, footer=footer)
        out["text"] = layout.signed("\n\n".join(filter(None, (out["text"], advice))), button=button, footer=footer)
    return out


# Template parts that are not wording to fill in.
_FIXED = ("button", "footer")

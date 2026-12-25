"""Shared TradeApp email frame. Only the app can supply markup and the embedded image."""
from __future__ import annotations

import base64
import html
from functools import lru_cache
from html.parser import HTMLParser
from io import BytesIO
from pathlib import Path

from PIL import Image

INK, PAPER, FOG, MIST = "#101719", "#eff3f3", "#526266", "#dce5e4"
FONT = "Arial,Helvetica,sans-serif"
LOGO_ID = "tradeapp-logo@tradeapp.co.za"
LOGO_SRC = f"cid:{LOGO_ID}"
SIGNATURE = "The TradeApp Team"
TABLE = 'role="presentation" border="0" cellpadding="0" cellspacing="0"'
LINK = ("display:inline-block;padding:14px 22px;background:#10644e;color:#ffffff;border-radius:8px;"
        "font-size:15px;line-height:20px;font-weight:bold;text-decoration:none;")


@lru_cache(maxsize=1)
def logo() -> bytes:
    """The same asset as the app and reports, already in the server image. Resize once per process."""
    path = Path(__file__).resolve().parents[2] / "mobile/assets/images/logo-tradeapp.png"
    with Image.open(path) as image, BytesIO() as out:
        image.thumbnail((336, 90), Image.Resampling.LANCZOS)
        image.save(out, "PNG")
        return out.getvalue()


def encoded_logo() -> str:
    return base64.b64encode(logo()).decode("ascii")


def preview(page: str) -> str:
    """A sandboxed browser preview has no access to the MIME parts."""
    return page.replace(f'src="{LOGO_SRC}"', f'src="data:image/png;base64,{encoded_logo()}"', 1)


def paragraphs(text: str, *, highlight: str = "") -> str:
    blocks = text.replace("\r\n", "\n").split("\n\n")
    result = []
    for block in blocks:
        if not block.strip():
            continue
        style = "margin:0 0 16px;"
        if block == highlight:
            style += (f"background:#eff8f5;border-left:3px solid #24bf91;padding:13px 16px;"
                      f"font-size:17px;font-weight:bold;line-height:26px;color:{INK};")
        result.append(f'<p style="{style}">{html.escape(block.strip()).replace(chr(10), "<br>")}</p>')
    return "".join(result)


def wrap(*, heading: str, body_html: str, category: str = "", button: tuple[str, str] | None = None,
         notice: str = "", footer: str = "", fallback: bool = True) -> str:
    """Only body_html is trusted markup. Never put recipient data in the logo or an image URL."""
    action = ""
    notes = []
    if button:
        label, url = map(html.escape, button)
        action = (f'<table {TABLE} style="margin:4px 0 20px;"><tr><td bgcolor="#10644e" style="border-radius:8px;">'
                  f'<a href="{url}" style="{LINK}">{label}</a></td></tr></table>')
        if fallback:
            notes.append(f'If the button doesn’t work, copy this link into your browser.<br>'
                         f'<span style="word-break:break-all;">{url}</span>')
    if footer:
        notes.append(html.escape(footer))
    foot = (f'<tr><td style="border-top:1px solid {MIST};background:#f8fafa;padding:18px 5%;'
            f'color:{FOG};font-size:13px;line-height:20px;">{"<br><br>".join(notes)}</td></tr>' if notes else "")
    advice = (f'<p style="margin:0 0 20px;font-size:14px;line-height:21px;color:{FOG};">{html.escape(notice)}</p>'
              if notice else "")
    return (
        f'<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" '
        f'content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"></head>'
        f'<body style="margin:0;background:{PAPER};"><table {TABLE} width="100%" bgcolor="{PAPER}">'
        f'<tr><td align="center" style="padding:20px 10px;"><table {TABLE} width="100%" bgcolor="#ffffff" '
        f'style="max-width:560px;table-layout:fixed;border:1px solid {MIST};border-radius:14px;overflow:hidden;'
        f'font-family:{FONT};overflow-wrap:anywhere;word-wrap:break-word;">'
        f'<tr><td bgcolor="{INK}" style="padding:20px 5%;border-bottom:3px solid #28c796;">'
        f'<table {TABLE} width="100%"><tr><td><img src="{LOGO_SRC}" width="156" alt="TradeApp" '
        f'style="display:block;border:0;color:#ffffff;font-size:20px;font-weight:bold;"></td>'
        f'<td align="right" style="font-size:11px;font-weight:bold;letter-spacing:1px;text-transform:uppercase;'
        f'color:#99ead1;">{html.escape(category)}</td></tr></table></td></tr>'
        f'<tr><td style="padding:26px 5%;color:#273739;font-size:16px;line-height:25px;">'
        f'<h1 style="margin:0 0 20px;font-size:24px;line-height:30px;letter-spacing:-.5px;color:{INK};">'
        f'{html.escape(heading)}</h1>{body_html}{advice}{action}'
        f'<p style="margin:24px 0 0;font-size:15px;line-height:22px;">Kind regards,<br>'
        f'<strong style="color:{INK};">{SIGNATURE}</strong></p></td></tr>{foot}'
        f'</table></td></tr></table></body></html>')


def signed(text: str, *, button: tuple[str, str] | None = None, footer: str = "") -> str:
    return "\n\n".join(filter(None, (text, f"{button[0]}: {button[1]}" if button else "",
                                     f"Kind regards,\n{SIGNATURE}", footer)))


class _Plain(HTMLParser):
    """Keep the action URL and table rows in the plain alternative of app-authored fragments."""
    def __init__(self):
        super().__init__()
        self.parts = []
        self.href = ""
        self.start = 0

    def handle_starttag(self, tag, attrs):
        if tag == "a":
            self.href = dict(attrs).get("href") or ""
            self.start = len(self.parts)
        elif tag in ("br", "li", "tr", "p"):
            self.parts.append("\n")
        elif tag in ("td", "th"):
            self.parts.append("  ")

    def handle_endtag(self, tag):
        if tag == "a" and self.href:
            if "".join(self.parts[self.start:]).strip() != self.href:  # a bare address isn't repeated
                self.parts.append(f" ({self.href})")
            self.href = ""
        elif tag in ("p", "tr"):
            self.parts.append("\n")

    def handle_data(self, data):
        self.parts.append(data)


def direct(subject: str, fragment: str) -> tuple[str, str]:
    """Direct mail and queued reports supply escaped HTML fragments rather than catalogue events."""
    fragment = fragment.removesuffix("<p>TradeApp</p>").removesuffix("<p>TradeAPP</p>")  # older billing notices in the queue
    plain = _Plain()
    plain.feed(fragment)
    plain.close()
    body = (fragment.replace("<p>", '<p style="margin:0 0 16px;">')
            .replace("<a href=", f'<a style="{LINK}" href=')
            .replace("<table", '<table style="margin:0 0 18px;width:100%;border-collapse:collapse;font-size:14px;"')
            .replace("<td>", f'<td style="padding:8px;border-bottom:1px solid {MIST};">')
            .replace("<li>", '<li style="margin-bottom:8px;">'))
    return signed("".join(plain.parts).strip()), wrap(heading=subject, body_html=body)

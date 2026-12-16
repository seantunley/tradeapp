"""The one branded layout every notification email uses (#1130). Admins change wording, never this frame.

Email clients ignore most CSS, so it is a fixed table with inline styles, about 2 KB. Colours come from the Car Feed
design system (docs/design/prototype-car-feed/DESIGN.md): an ink header band with the TradeAPP wordmark, a white card
on paper, ink for the one action (white is the action colour on night screens; on a light page that is ink). No
images: nothing to host, nothing a mail client blocks, nothing that tracks opens.

Everything that comes from a template or from data arrives here already escaped; this module adds only markup.
"""
from __future__ import annotations

import html
from typing import Optional

INK, PAPER, FOG, MIST, WHITE = "#121316", "#E9E4DC", "#5A6472", "#D9D3C9", "#FFFFFF"
FONT = "-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif"


def paragraphs(text: str) -> str:
    """Escaped plain text to paragraphs: a blank line starts a new one, a single line break stays a break."""
    blocks = [b.strip() for b in text.replace("\r\n", "\n").split("\n\n") if b.strip()]
    return "".join(
        f'<p style="margin:0 0 16px;font-size:15px;line-height:1.55;color:{INK};">'
        f'{html.escape(b).replace(chr(10), "<br>")}</p>' for b in blocks)


def wrap(*, heading: str, body_html: str, button: Optional[tuple[str, str]] = None, footer: str = "") -> str:
    """The whole email. `heading` and `footer` are plain text; `body_html` comes from paragraphs(); `button` is
    (label, https URL)."""
    action = ""
    if button:
        label, url = button
        action = (f'<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 20px;"><tr>'
                  f'<td style="background:{INK};border-radius:8px;">'
                  f'<a href="{html.escape(url, quote=True)}" style="display:inline-block;padding:13px 22px;'
                  f'font-family:{FONT};font-size:15px;font-weight:700;color:{WHITE};text-decoration:none;">'
                  f'{html.escape(label)}</a></td></tr></table>'
                  f'<p style="margin:0 0 16px;font-size:12px;line-height:1.5;color:{FOG};">If the button does not work, '
                  f'copy this link into your browser:<br><span style="word-break:break-all;">{html.escape(url)}</span></p>')
    note = (f'<p style="margin:0;font-size:12px;line-height:1.5;color:{FOG};">{html.escape(footer)}</p>'
            if footer else "")
    return (
        f'<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">'
        f'<meta name="color-scheme" content="light"></head>'
        f'<body style="margin:0;padding:0;background:{PAPER};">'
        f'<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:{PAPER};">'
        f'<tr><td align="center" style="padding:24px 12px;">'
        f'<table role="presentation" width="100%" cellpadding="0" cellspacing="0" '
        f'style="max-width:560px;background:{WHITE};border-radius:12px;overflow:hidden;font-family:{FONT};">'
        f'<tr><td style="background:{INK};padding:18px 28px;font-size:19px;font-weight:800;letter-spacing:.2px;'
        f'color:{WHITE};">TradeAPP</td></tr>'
        f'<tr><td style="padding:28px 28px 8px;">'
        f'<h1 style="margin:0 0 16px;font-size:21px;line-height:1.3;font-weight:700;color:{INK};">'
        f'{html.escape(heading)}</h1>{body_html}{action}</td></tr>'
        f'<tr><td style="padding:16px 28px 24px;border-top:1px solid {MIST};">{note}'
        f'<p style="margin:8px 0 0;font-size:12px;color:{FOG};">TradeAPP</p></td></tr>'
        f'</table></td></tr></table></body></html>')

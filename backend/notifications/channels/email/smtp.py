"""Email through the owner's outgoing mail server (SMTP). Stage 1 of #866; design in
docs/architecture/notifications-architecture.md, sections 6 and 9.

- Port 587 with STARTTLS or 465 with implicit TLS. Port 25 and plain connections are refused. The certificate is
  verified against the configured host name, and the password is sent only after TLS.
- The host must be a public DNS name. Every address it resolves to is checked (no loopback, private, link-local,
  metadata or other non-public range) and the connection goes to the exact address that passed, so a short-lived
  DNS record cannot redirect it to an internal service.
- One session per message, in a worker thread (standard library only, the event loop never blocks). Each step has
  an 8 s socket timeout.
- Never `sendmail()`: `mail()`, `rcpt()` and `DATA` run as separate steps with the stage recorded before each, so
  a failure says whether the server could have the message. The point of no return is the 354 reply to DATA; after
  it anything but a final reply is Uncertain.
- Nothing the server says is kept: failures carry a fixed reason code only. The conversation, recipient, body and
  password are never logged.
"""
from __future__ import annotations

import asyncio
import ipaddress
import re
import smtplib
import socket
import time
import ssl
from dataclasses import dataclass
from email.headerregistry import Address
from email.message import EmailMessage
from email.utils import formatdate
from typing import Optional

from notifications import layout
from notifications.channels.base import ConfigError, Message, NotSubmitted, Outcome, Refused, Uncertain

STEP_TIMEOUT_S = 8  # any single step before the message
PRE_DATA_BUDGET_S = 15  # all steps up to the 354 reply together: a slow server fails here as "not submitted"
POST_DATA_TIMEOUT_S = 6  # body and final reply: 15 + 6 + 6 stays inside the outbox's 30 s deadline
SECURITY = {"starttls": 587, "tls": 465}
_HOST = re.compile(r"^(?=.{1,253}$)(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))+$", re.I)
_EMAIL = re.compile(r"^[^@\s<>\"\r\n]{1,64}@[a-z0-9.-]{1,253}$", re.I)


@dataclass(frozen=True)
class SmtpSettings:
    host: str
    port: int
    security: str
    username: str
    password: str
    from_address: str
    from_name: str = "TradeApp"
    reply_to: Optional[str] = None
    bounce_address: Optional[str] = None


def domain(address: str) -> str:
    return address.rsplit("@", 1)[-1].lower()


def problems(s: SmtpSettings) -> list[str]:
    """Why these settings can't be used, as fixed codes. Empty when they pass the offline checks."""
    out = []
    if not _HOST.match(s.host or "") or _is_ip(s.host):
        out.append("host_invalid")
    if SECURITY.get(s.security) != s.port:
        out.append("port_security_invalid")  # 587 + starttls or 465 + tls; never 25, never plain
    if not s.username or len(s.username) > 254 or any(c in s.username for c in "\r\n"):
        out.append("username_invalid")
    if not s.password or len(s.password) > 1024 or any(c in s.password for c in "\r\n"):
        out.append("password_invalid")
    if not _EMAIL.match(s.from_address or ""):
        out.append("from_invalid")
    if not s.from_name or len(s.from_name) > 80 or any(c in s.from_name for c in "\r\n<>\""):
        out.append("from_name_invalid")
    if s.reply_to and not _EMAIL.match(s.reply_to):
        out.append("reply_to_invalid")
    if s.bounce_address and (not _EMAIL.match(s.bounce_address) or domain(s.bounce_address) != domain(s.from_address or "")):
        out.append("bounce_invalid")  # on the from domain, or SPF alignment for DMARC breaks
    return out


def _is_ip(host: str) -> bool:
    try:
        ipaddress.ip_address(host)
        return True
    except ValueError:
        return False


def resolve(host: str, port: int) -> str:
    """The one public address to connect to. Refuses the host if any address it resolves to is not public."""
    try:
        infos = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    except (socket.gaierror, UnicodeError):
        raise NotSubmitted("host_not_found") from None
    addresses = [info[4][0] for info in infos]
    if not addresses:
        raise NotSubmitted("host_not_found")
    for a in addresses:
        ip = ipaddress.ip_address(a.split("%", 1)[0])
        if not ip.is_global or ip.is_multicast:
            raise ConfigError("host_not_public")
    return addresses[0]


class _Pinned:
    """Connects to the checked address while TLS still verifies the configured host name (smtplib keeps the name in
    self._host and passes it as server_hostname)."""
    pinned: str = ""

    def _get_socket(self, host, port, timeout):
        return super()._get_socket(self.pinned or host, port, timeout)


class _PinnedSMTP(_Pinned, smtplib.SMTP):
    pass


class _PinnedSMTPS(_Pinned, smtplib.SMTP_SSL):
    pass


class _Budget:
    """One time budget for every step before the message. Each step gets at most STEP_TIMEOUT_S and never more than
    what is left, so the session reaches the 354 reply (or gives up, certainly unsent) well before the outbox's 30 s
    deadline, which would otherwise hold a message that was never sent as uncertain."""

    def __init__(self, seconds: float = PRE_DATA_BUDGET_S):
        self.until = time.monotonic() + seconds

    def left(self) -> float:
        left = self.until - time.monotonic()
        if left <= 0:
            raise NotSubmitted("server_slow")
        return min(STEP_TIMEOUT_S, left)

    def step(self, c) -> None:
        """Before each step: the socket waits no longer than what is left."""
        sock = getattr(c, "sock", None)
        timeout = self.left()
        if sock is not None:
            sock.settimeout(timeout)


def _client(s: SmtpSettings, address: str, context: ssl.SSLContext, timeout: float = STEP_TIMEOUT_S):
    """A connected, unauthenticated client. Replaced in tests."""
    if s.security == "tls":
        c = _PinnedSMTPS(timeout=timeout, context=context)
    else:
        c = _PinnedSMTP(timeout=timeout)
    c.pinned = address
    c.connect(s.host, s.port)
    return c


def build(s: SmtpSettings, msg: Message) -> bytes:
    m = EmailMessage()
    m["From"] = Address(s.from_name, addr_spec=s.from_address)
    m["To"] = msg.to
    m["Subject"] = msg.subject
    m["Date"] = formatdate(localtime=False, usegmt=True)
    m["Message-ID"] = f"<{msg.delivery_id}@{domain(s.from_address)}>"  # an operator matches a bounce notice by it
    if s.reply_to:
        m["Reply-To"] = s.reply_to
    m.set_content(msg.text)
    if msg.html:
        m.add_alternative(msg.html, subtype="html")
        if layout.LOGO_SRC in msg.html:
            m.get_payload()[-1].add_related(layout.logo(), maintype="image", subtype="png",
                                            cid=f"<{layout.LOGO_ID}>", disposition="inline", filename="tradeapp.png")
    return m.as_bytes(policy=m.policy.clone(linesep="\r\n"))


def _quote(data: bytes) -> bytes:
    data = re.sub(rb"(?m)^\.", b"..", data)
    if not data.endswith(b"\r\n"):
        data += b"\r\n"
    return data + b".\r\n"


def _open(s: SmtpSettings, budget: "_Budget"):
    """Resolve, connect, TLS and sign in. Every failure here is before the message, so never Uncertain. A session
    that fails part-way is closed at once, not left to the garbage collector."""
    opened: list = []
    try:
        return _sign_in(s, budget, opened)
    except BaseException:
        for c in opened:
            try:
                c.close()
            except Exception:  # noqa: BLE001  # silent-ok: closing a session that already failed
                pass
        raise


def _sign_in(s: SmtpSettings, budget: "_Budget", opened: list):
    address = resolve(s.host, s.port)
    budget.left()  # a slow name lookup counts against the same budget
    context = ssl.create_default_context()
    try:
        c = _client(s, address, context, timeout=budget.left())
        opened.append(c)
        budget.step(c)
        c.ehlo()
        if s.security == "starttls":
            if not c.has_extn("starttls"):
                raise ConfigError("tls_not_offered")
            budget.step(c)
            c.starttls(context=context)
            budget.step(c)
            c.ehlo()
    except ssl.SSLError:
        raise ConfigError("tls_failed") from None
    except smtplib.SMTPResponseException as e:
        raise (NotSubmitted("server_busy") if 400 <= e.smtp_code < 500 else ConfigError("server_refused")) from None
    except (smtplib.SMTPException, OSError):  # refused, timed out, dropped: the server has nothing
        raise NotSubmitted("server_unreachable") from None
    try:
        budget.step(c)
        c.login(s.username, s.password)
    except smtplib.SMTPAuthenticationError:
        _quit(c)
        raise ConfigError("auth_failed") from None
    except smtplib.SMTPNotSupportedError:
        _quit(c)
        raise ConfigError("auth_not_offered") from None
    except smtplib.SMTPResponseException as e:
        _quit(c)
        raise (NotSubmitted("server_busy") if 400 <= e.smtp_code < 500 else ConfigError("auth_failed")) from None
    except (smtplib.SMTPException, OSError):
        raise NotSubmitted("server_unreachable") from None
    return c


def _quit(c) -> None:
    try:
        c.quit()
    except Exception:  # noqa: BLE001 - the result is already decided  # silent-ok: closing a finished session
        try:
            c.close()
        except Exception:  # noqa: BLE001  # silent-ok: closing a finished session that would not quit
            pass


def check_sync(s: SmtpSettings) -> None:
    """Connect, TLS and sign in, then quit without sending. Raises a typed failure, or returns."""
    _quit(_open(s, _Budget()))


def send_sync(s: SmtpSettings, msg: Message) -> Outcome:
    from core import aws_development
    if not aws_development.allowed("email", msg.to):
        raise Refused("recipient_invalid")
    if not _EMAIL.match(msg.to or ""):
        raise Refused("recipient_invalid")
    try:
        body = build(s, msg)  # before the session: a bad header fails here, with nothing sent
    except (ValueError, TypeError):
        raise Refused("message_invalid") from None
    budget = _Budget()
    c = _open(s, budget)
    stage = "mail"
    try:
        budget.step(c)
        code, _ = c.mail(s.bounce_address or s.from_address)
        if code != 250:
            raise NotSubmitted("server_busy") if 400 <= code < 500 else ConfigError("sender_refused")
        stage = "rcpt"
        budget.step(c)
        code, _ = c.rcpt(msg.to)
        if code not in (250, 251):
            raise NotSubmitted("server_busy") if 400 <= code < 500 else Refused("recipient_refused")
        stage = "data"
        budget.step(c)
        c.putcmd("data")
        code, _ = c.getreply()
        if code != 354:
            raise NotSubmitted("server_busy") if 400 <= code < 500 else Refused("message_refused")
        stage = "body"  # the point of no return: from here the server may have the message
        if getattr(c, "sock", None) is not None:
            c.sock.settimeout(POST_DATA_TIMEOUT_S)
        c.send(_quote(body))
        code, _ = c.getreply()
    except (NotSubmitted, ConfigError, Refused):
        _quit(c)
        raise
    except Exception:  # noqa: BLE001 - a dropped connection or timeout; which one doesn't matter, the stage does  # silent-ok: re-raised as a typed failure
        _quit(c)
        if stage == "body":
            raise Uncertain("no_final_reply") from None
        raise NotSubmitted("server_unreachable") from None
    _quit(c)
    if code == 250:
        return Outcome()
    if 400 <= code < 500:
        raise NotSubmitted("server_busy")  # the server said it did not take it
    if 500 <= code < 600:
        raise Refused("message_refused")
    raise Uncertain("unexpected_reply")


async def check(s: SmtpSettings) -> None:
    await asyncio.to_thread(check_sync, s)


async def send(s: SmtpSettings, msg: Message) -> Outcome:
    return await asyncio.to_thread(send_sync, s, msg)

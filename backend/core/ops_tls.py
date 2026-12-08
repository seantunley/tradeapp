"""Read-only observations of the database client's negotiated transport.

asyncpg has no public TLS inspection API (currently pinned in requirements).
Keep its private transport access here, and fail to unknown if that interface
changes. pg_stat_ssl describes the server-side session, not a proxy's client.
Never return a DSN, certificate identity or exception text.
"""
import ssl
import os
from urllib.parse import urlsplit


def verification_required(url: str, mode: str) -> bool:
    return mode.strip().lower() == 'production' and (urlsplit(url).hostname or '') not in ('localhost', '127.0.0.1', '::1')


def client_tls(conn, *, required=None) -> dict:
    if required is None:
        required = verification_required(os.environ.get('DATABASE_URL', ''), os.environ.get('APP_ENV', 'production'))
    exempt = {'status': 'not_required', 'detail': 'Verified client TLS not required by local/development policy'}
    unknown = {"status": "not_measured", "detail": "Client transport could not be inspected"}
    try:
        transport = conn._transport
        if transport is None or transport.is_closing():
            return unknown
        tls = transport.get_extra_info("ssl_object")
        if tls is None:
            return {"status": "fail", "detail": "Client connection is not encrypted"} if required else exempt
        version = tls.version()
        cipher = tls.cipher()
        if not version or not cipher:
            return unknown
        hostname = tls.context.check_hostname
        certificate = tls.context.verify_mode == ssl.CERT_REQUIRED
        return {
            "status": "ok" if hostname and certificate else "fail" if required else "not_required",
            "detail": f"{version} {cipher[0]} · " + (
                "certificate and hostname verified" if hostname and certificate
                else "certificate or hostname verification not enabled"),
            "version": version, "cipher": cipher[0],
            "hostname_verified": hostname, "certificate_verified": certificate,
        }
    except Exception:  # silent-ok: a reading that can't be taken is shown in the cockpit as failed or unknown, never as healthy
        return unknown


def server_tls(row) -> dict:
    if not row or row.get("ssl") is None:
        return {"status": "not_measured", "detail": "PostgreSQL session transport unavailable"}
    if row["ssl"]:
        return {"status": "ok", "detail": f"{row.get('version')} {row.get('cipher')}"}
    return {"status": "provider", "detail": (
        "PostgreSQL reports no TLS on its session. A provider proxy may terminate client TLS; "
        "this does not establish the security of provider-internal hops.")}

"""Offline smoke test inside the proxy's loopback-only network namespace."""
import socket
import ssl
import threading
import time

HOST = "www.autotrader.co.za"
RELAY = "autotrader-relay.tradeapp.invalid"
seen = []
origin = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
origin.load_cert_chain("origin.pem")


def receive():
    with socket.create_server(("127.0.0.1", 10443)) as server:
        server.settimeout(12)
        with server.accept()[0] as raw:
            if not allowed.is_set():
                raise AssertionError("unauthorised upstream connection")
            raw.settimeout(3)
            with origin.wrap_socket(raw, server_side=True) as secure:
                seen.append(secure.recv(128))
                secure.sendall(b"sample result")


def request(port, hostname, trust, cert=None):
    ctx = ssl.create_default_context(cafile=trust)
    if cert:
        ctx.load_cert_chain(cert)
    with socket.create_connection(("127.0.0.1", port), timeout=3) as raw:
        with ctx.wrap_socket(raw, server_hostname=hostname) as sock:
            sock.sendall(b"sample query")
            return sock.recv(128)


def rejected(*params):
    try:
        data = request(*params)
    except (ssl.SSLError, ConnectionResetError, BrokenPipeError):
        return
    if data:
        raise AssertionError("unauthorised response")


if __name__ == "__main__":
    for attempt in range(60):
        try:
            socket.create_connection(("127.0.0.1", 9443), timeout=1).close()
            break
        except ConnectionRefusedError:
            time.sleep(0.05)
    # A stalled client must release its slot before the normal 45-second traffic timeout.
    with socket.create_connection(("127.0.0.1", 8443), timeout=8) as idle:
        try:
            if idle.recv(1):
                raise AssertionError("unexpected response before TLS")
        except ConnectionResetError:
            pass  # silent-ok: a reset also releases the idle slot
    allowed = threading.Event()
    thread = threading.Thread(target=receive)
    thread.start()
    time.sleep(0.1)
    # Confirm mTLS rejects absent and unrelated certs and non-provider inner SNI.
    rejected(8443, RELAY, "server.crt")
    rejected(8443, RELAY, "server.crt", "stranger.pem")
    rejected(9443, "other.invalid", "origin.crt")
    rejected(9444, HOST, "origin.crt")
    rejected(9445, HOST, "origin.crt")
    allowed.set()
    result = request(9443, HOST, "origin.crt")
    thread.join()
    if seen != [b"sample query"] or result != b"sample result":
        raise AssertionError("missing or repeated TLS exchange")
    print("PASS: nested TLS, client and server trust, SNI and relay outage")

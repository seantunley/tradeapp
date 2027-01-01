"""Build a separate AWS market link candidate. The installed config is never edited."""
import argparse
from pathlib import Path
import re

DIRECT = ("    server public0 www.autotrader.co.za:443 resolvers docker "
          "resolve-prefer ipv4 init-addr last,libc,none")
RELAY = "autotrader-relay.tradeapp.invalid"


def render(source: str, endpoint: str) -> str:
    match = re.fullmatch(r"[a-z0-9][a-z0-9-]{0,61}[a-z0-9]\.proxy\.rlwy\.net:([1-9][0-9]{0,4})", endpoint)
    if not match or int(match[1]) > 65535:
        raise ValueError("expected the assigned Railway TCP proxy host and port")
    block = "backend dest0\n" + DIRECT + "\n"
    required = ("acl site0 req.ssl_sni -i www.autotrader.co.za",
                "use_backend dest0 if site0", "tcp-request content reject")
    if (source.count(block) != 1 or source.count("backend dest0\n") != 1
            or any(source.count("    " + line + "\n") != 1 for line in required)
            or not re.search(re.escape(block) + r"(?=backend dest1\n|\Z)", source)):
        raise ValueError("market allowlist changed or route already enabled")
    route = (
        "backend dest0\n"
        "    retries 0\n"
        f"    server at_relay {endpoint} resolvers docker resolve-prefer ipv4 init-addr libc,none "
        f"ssl ssl-min-ver TLSv1.3 sni str({RELAY}) verify required verifyhost {RELAY} "
        "ca-file /run/at/server.crt crt /run/at/client.pem\n"
    )
    return source.replace(block, route)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("baseline", type=Path)
    parser.add_argument("endpoint")
    parser.add_argument("candidate", type=Path)
    args = parser.parse_args()
    config = render(args.baseline.read_text(encoding="utf-8"), args.endpoint)
    with args.candidate.open("x", encoding="utf-8", newline="\n") as output:
        output.write(config)

"""Render a separate development link candidate. No secrets, TLS termination or live edits."""
import argparse
from pathlib import Path

HOST = "api.apify.com"
REJECT = "    tcp-request content reject\n"
LAST = "    use_backend dest7 if site7\n"


def render(source: str) -> str:
    before, reject, after = source.partition(REJECT)
    if (not reject or source.count(REJECT) != 1 or source.count("frontend ") != 1
            or before.count("frontend approved_read_sites\n") != 1
            or before.count("    acl site7 req.ssl_sni -i dev.tradeapp.co.za\n") != 1
            or after.count(LAST) != 1 or after.index(LAST) > after.find("\nbackend dest0\n")
            or after.count("\nbackend dest7\n") != 1
            or any(item in source for item in (HOST, "apify_api", "market_api"))):
        raise ValueError("unexpected market link or route already present")
    rules = (f"    acl apify_api req.ssl_sni -i {HOST}\n"
             "    tcp-request content accept if { req.ssl_hello_type 1 } apify_api\n")
    routes = after.replace(LAST, LAST + "    use_backend market_api if apify_api\n")
    return (before + rules + reject + routes.rstrip("\n") + "\n"
            "backend market_api\n"
            "    retries 0\n"
            f"    server fixed_api {HOST}:443 resolvers docker resolve-prefer ipv4 init-addr libc,none\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("baseline", type=Path)
    parser.add_argument("candidate", type=Path)
    args = parser.parse_args()
    candidate = render(args.baseline.read_text(encoding="utf-8"))
    with args.candidate.open("x", encoding="utf-8", newline="\n") as stream:
        stream.write(candidate)

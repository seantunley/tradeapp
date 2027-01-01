#!/bin/sh
# Create one short-lived leaf on its own host. Exchange only the public .crt files.
set -eu
umask 077
case "${1:-}" in
    client) name=tradeapp-dev-market; purpose=clientAuth ;;
    server) name=autotrader-relay.tradeapp.invalid; purpose=serverAuth ;;
    *) echo 'Use client or server, and a new directory.' >&2; exit 2 ;;
esac
case "${3:-7}" in
    7|90) days=${3:-7} ;;
    *) echo 'Lifetime must be 7 days for tests or 90 days for development.' >&2; exit 2 ;;
esac
mkdir -m 700 "$2"
cd "$2"
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes \
    -days "$days" -subj "/CN=$name" -addext "subjectAltName=DNS:$name" \
    -addext "basicConstraints=critical,CA:FALSE" -addext "extendedKeyUsage=$purpose" \
    -addext "keyUsage=critical,digitalSignature" -keyout leaf.key -out "$1.crt"
cat "$1.crt" leaf.key > "$1.pem"
rm leaf.key

#!/bin/sh
set -eu
umask 077
dir=$(mktemp -d /dev/shm/at.XXXXXXXX)
cd "$dir"
printf '%s' "${AT_RELAY_SERVER_PEM_B64:?server identity missing}" | base64 -d > server.pem
printf '%s' "${AT_RELAY_CLIENT_CERT_B64:?client trust missing}" | base64 -d > client.crt
unset AT_RELAY_SERVER_PEM_B64 AT_RELAY_CLIENT_CERT_B64
exec haproxy -W -db -f /opt/route/relay.cfg

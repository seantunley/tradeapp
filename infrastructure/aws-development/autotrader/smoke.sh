#!/bin/sh
# Run as root on a disposable Linux runner with Docker, nsenter, Python 3 and OpenSSL.
# No external network, host ports, provider requests, application credentials or live config.
set -eu
cd "$(dirname "$0")"
image=$(awk '/^FROM / {print $2}' Dockerfile)
tmp=$(mktemp -d /dev/shm/at-test.XXXXXXXX)
name=at-test-${tmp##*.}
trap 'docker rm -f "$name" >/dev/null 2>&1 || true; rm -rf "$tmp"' EXIT
sh identity.sh client "$tmp/a"
sh identity.sh client "$tmp/b"
sh identity.sh server "$tmp/c"
cp "$tmp/a/client."* "$tmp/"
cp "$tmp/b/client.pem" "$tmp/stranger.pem"
cp "$tmp/c/server."* "$tmp/"
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 1 \
    -subj /CN=www.autotrader.co.za -addext subjectAltName=DNS:www.autotrader.co.za \
    -keyout "$tmp/key" -out "$tmp/origin.crt"
cat "$tmp/origin.crt" "$tmp/key" > "$tmp/origin.pem"
cp probe.py start.sh "$tmp/"
sed -e '/^resolvers platform/,/^$/d' \
    -e 's/www.autotrader.co.za:443 resolvers platform .* maxconn/127.0.0.1:10443 maxconn/' relay.cfg > "$tmp/relay.cfg"
printf '%s\n' 'frontend approved_read_sites' '    acl site0 req.ssl_sni -i www.autotrader.co.za' \
    '    tcp-request content reject' '    use_backend dest0 if site0' 'backend dest0' \
    '    server public0 www.autotrader.co.za:443 resolvers docker resolve-prefer ipv4 init-addr last,libc,none' > "$tmp/base"
python3 render.py "$tmp/base" sample.proxy.rlwy.net:8443 "$tmp/out"
for port in 9443 9444 9445; do
    upstream=8443
    trust=server.crt
    if [ "$port" = 9444 ]; then trust=client.crt; fi
    if [ "$port" = 9445 ]; then upstream=18443; fi
    printf '\nfrontend test%s\n    bind 127.0.0.1:%s\n    default_backend route%s\n' "$port" "$port" "$port"
    sed -n '/^backend dest0/,$p' "$tmp/out" | sed -e "s/dest0/route$port/" \
        -e "s/sample.proxy.rlwy.net:8443 resolvers docker .* ssl ssl-min/127.0.0.1:$upstream ssl ssl-min/" \
        -e "s|/run/at/server.crt|/opt/route/$trust|" -e 's|/run/at/client.pem|/opt/route/client.pem|'
done >> "$tmp/relay.cfg"
cd "$tmp"
mkdir mount
cp client.pem server.crt client.crt relay.cfg start.sh mount/
chown -R 99:99 mount
export AT_RELAY_SERVER_PEM_B64=$(base64 -w0 server.pem)
export AT_RELAY_CLIENT_CERT_B64=$(base64 -w0 client.crt)
docker run --pull=never --network none --name "$name" -d --read-only --cap-drop ALL \
    --security-opt=no-new-privileges -v "$tmp/mount:/opt/route:ro" \
    -e AT_RELAY_SERVER_PEM_B64 -e AT_RELAY_CLIENT_CERT_B64 --entrypoint sh "$image" /opt/route/start.sh >/dev/null
unset AT_RELAY_SERVER_PEM_B64 AT_RELAY_CLIENT_CERT_B64
sleep 1
pid=$(docker inspect --format '{{.State.Pid}}' "$name")
rc=0
nsenter --net --target "$pid" python3 probe.py || rc=$?
docker logs "$name"
exit "$rc"

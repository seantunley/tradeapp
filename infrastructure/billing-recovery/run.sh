#!/bin/sh
set -eu
umask 077
# Use Debian-signed packages. Package scripts receive no source or upload credentials.
env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin DEBIAN_FRONTEND=noninteractive /bin/sh -ec '
apt-get -o Acquire::Retries=2 update -qq
apt-get install --no-install-recommends -y -qq ca-certificates postgresql-client-15 redis-tools python3-cryptography python3-botocore >/dev/null
'
printf %s "$BILLING_SCRIPT" > /tmp/capture.py
unset BILLING_SCRIPT
exec /usr/bin/python3 -I /tmp/capture.py

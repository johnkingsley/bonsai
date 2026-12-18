#!/bin/sh
set -eu
umask 077
secret=$(cat /run/turn-secret)
case "$secret" in *[!0-9a-f]*) exit 1 ;; esac
[ "${#secret}" = 64 ] || exit 1
test -s /run/tls/fullchain.pem && test -r /run/tls/fullchain.pem || exit 1
test -s /run/tls/privkey.pem && test -r /run/tls/privkey.pem || exit 1
# Keep the signing key out of process arguments, Docker metadata and persistent container storage.
cat /run/turnserver.conf > /tmp/turnserver.conf
printf 'static-auth-secret=%s\n' "$secret" >> /tmp/turnserver.conf
exec /usr/local/bin/bonsai-turnserver -c /tmp/turnserver.conf --use-auth-secret --realm="$TURN_HOST" --external-ip="$TURN_IP"

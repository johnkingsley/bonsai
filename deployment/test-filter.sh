#!/bin/sh
# Test only the filter. No Fail2ban daemon or firewall access is needed.
set -eu
cd "$(dirname "$0")"
sample=$(mktemp)
trap 'rm -f "$sample"' EXIT
stamp=$(date '+%Y-%m-%d %H:%M:%S')
cat >"$sample" <<END
$stamp bonsai event=login_failed ip=192.0.2.1
$stamp bonsai event=registration_failed ip=2001:db8::1
$stamp bonsai event=recovery_failed ip=192.0.2.1
$stamp bonsai event=login_success ip=192.0.2.1
$stamp bonsai event=rate_limited ip=192.0.2.1
$stamp bonsai event=admin_denied ip=192.0.2.1
$stamp bonsai event=login_failed ip=untrusted.example
$stamp bonsai event=login_failed ip=192.0.2.1 extra
END
result=$(LC_ALL=C fail2ban-regex "$sample" "$PWD/bonsai.conf")
printf '%s\n' "$result"
printf '%s\n' "$result" | grep -q '8 lines, 0 ignored, 3 matched, 5 missed'

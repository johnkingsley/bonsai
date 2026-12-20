# Private TURN for production voice chat

This optional service targets the [Apache VPS deployment](README.md) with rootful Docker and a public IPv4 address assigned directly to the host. Run the setup as root in /opt/bonsai. Use a maintenance window for container replacement.

Bonsai checks the session and table membership on each voice poll. Players and viewers, including guests, receive relay credentials only while another voice participant is present. Protect table invitations accordingly. Browsers prefer direct WebRTC and can fall back to Coturn. Enabling this overlay replaces the default Google STUN server and any static ICE_SERVERS entries.

Credentials authorize new allocations for ten minutes and refresh after eight minutes. Leaving stops renewal. A participant can copy credentials and use them elsewhere until expiry. Existing allocations may last longer. Coturn cannot verify which web page sent a request. Keep the host clock synchronized.

## DNS and certificate

Create a dedicated DNS A record such as turn.example.org pointing to the VPS. Omit AAAA records for this IPv4-only setup. Add `ServerAlias turn.example.org` inside the **port 80** VirtualHost in /etc/apache2/sites-available/bonsai.conf so Certbot can validate the hostname. Preserve this line when reinstalling that template. Use a separate certificate to keep the game's HTTPS key out of Coturn.

```sh
cd /opt/bonsai
turn=turn.example.org
apache2ctl configtest && systemctl reload apache2
certbot certonly --webroot -w /var/www/bonsai-acme -d "$turn" --cert-name "$turn"
```

Add these settings to /opt/bonsai/.env, substituting the actual hostname and public address. Never use 0.0.0.0 here.

```dotenv
TURN_HOST=turn.example.org
TURN_IP=203.0.113.10
```

If another service uses port 3478, check an alternative with `ss -lntup 'sport = :3479'`. If both TCP and UDP are free, set `TURN_PORT=3479` in .env. Compose publishes that port for both protocols and Bonsai advertises it to browsers. Coturn still listens on 3478 inside Docker. Keep the TLS and media ports unchanged.

## Provision files and enable

The root-only .turn directory protects the shared secret on the host. Both unprivileged containers read it through individual read-only file mounts. Keep the directory at mode 0700. Never put the key in Git, .env, ICE_SERVERS or command arguments. The TLS key is mounted only in Coturn.

```sh
install -d -m 700 .turn
install -d -m 755 .turn/tls
( set -Ce; umask 077; openssl rand -hex 32 > .turn/secret; chmod 444 .turn/secret )
cat >/etc/letsencrypt/renewal-hooks/deploy/bonsai-turn <<'HOOK'
#!/bin/sh
set -eu
cd /opt/bonsai
[ "$RENEWED_LINEAGE" = "/etc/letsencrypt/live/turn.example.org" ] || exit 0
install -m 400 -o 65534 "$RENEWED_LINEAGE/privkey.pem" .turn/tls/privkey.pem
install -m 444 "$RENEWED_LINEAGE/fullchain.pem" .turn/tls/fullchain.pem
if [ -f .turn/enabled ]; then deployment/compose restart turn; fi
HOOK
hook=/etc/letsencrypt/renewal-hooks/deploy/bonsai-turn
sed -i "s/turn.example.org/$turn/g" "$hook"
chmod 700 "$hook"
RENEWED_LINEAGE="/etc/letsencrypt/live/$turn" "$hook"
touch .turn/enabled
deployment/compose config -q && deployment/compose build
```

When upgrading from the 100-port configuration, allow the additional UDP ports 49260–49309 at the VPS provider and in the Docker forwarding path before recreating the containers. If a custom `TURN_PORT` falls within the expanded media range, move it outside 49160–49309 and update its firewall rules.

After a successful build, replace both containers, including any left by a failed start. This preserves the database volume and works with standalone Compose 1.29.

```sh
deployment/compose stop bonsai turn && deployment/compose rm -f bonsai turn
deployment/compose up -d
deployment/compose ps
deployment/compose logs --tail=60 turn
```

## Firewall and verification

Keep Coturn on its dedicated Docker network with one IPv4 address. At startup, Bonsai maps TURN_IP to that container address. Coturn allows that one address through the private network restrictions so two players using the same server can exchange packets. Other private addresses remain blocked. Keep the IPv6 deny range starting at `::1` because Coturn treats `::` as a wildcard that also matches IPv4.

When testing two relayed players, look for a selected pair with two relay candidates on TURN_IP and different UDP ports. Check audio in both directions. Denials for private client addresses are expected during negotiation. A public IPv4 address denied by the IPv6 range indicates the old configuration is still active.

Allow inbound UDP and TCP on TURN_PORT (default 3478), TCP 5349 for TLS, and UDP 49160–49309 for media. Apply the policy at the VPS provider and in Docker's forwarding path. [Docker publishing](https://docs.docker.com/engine/network/packet-filtering-firewalls/) can bypass host INPUT rules. Leave port 3000 on loopback. Keep administration ports closed. TURN traffic goes directly to Coturn. Apache and its Fail2ban jail only protect the web app.

From another network check the certificate with `openssl s_client -connect turn.example.org:5349 -servername turn.example.org -verify_hostname turn.example.org -verify_return_error </dev/null`. Join one table from two networks and enable voice on both. Check about:webrtc or chrome://webrtc-internals for relay candidates. On a network where direct connections fail, confirm a selected relay pair and two-way audio. Keep the call open through renewal and try reconnecting after ten minutes.

Monitor `deployment/compose logs --tail=100 turn`, Docker network usage and VPS bandwidth alerts. Investigate repeated authentication errors or unexpected traffic. The pinned image defaults to disabled CLI and web administration. Our [Coturn configuration](turnserver.conf) disables public STUN and TCP relay destinations, blocks private and special-use addresses and limits each user to 32 allocations, with 128 overall. The total capacity of 4,096,000 bytes/s in each direction lets all 128 allocations reserve 32,000 bytes/s each. Review the image digest in Dockerfile.turn when applying security updates.

## Rotate or disable

For rotation, stop both services and replace the key, then recreate the containers so both mounts reflect the new file. Calls disconnect.

```sh
cd /opt/bonsai
( set -e; umask 077
  openssl rand -hex 32 > .turn/secret.new
  chmod 444 .turn/secret.new
  deployment/compose stop bonsai turn
  deployment/compose rm -f bonsai turn
  mv .turn/secret.new .turn/secret
  deployment/compose up -d
)
```

To disable, close the TURN firewall ports, stop and remove both containers as above, then rename .turn/enabled to .turn/disabled before running `deployment/compose up -d`. Review ICE_SERVERS first because the original configuration becomes active again.

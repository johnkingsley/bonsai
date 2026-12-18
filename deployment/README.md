# Bonsai on Linode with Apache and Fail2ban

This guide assumes a Debian or Ubuntu VPS with Apache 2.4, systemd, rootful Docker, Docker Compose and an existing Fail2ban installation. Apache must be the first public server receiving the request. Keep Linode DNS. No Cloudflare account, tunnel or public port 3000 is required.

Run the commands in a root Bash shell on the VPS. Use a dedicated hostname and replace `bonsai.example.org` below. These examples use the same shell throughout.

## 1. DNS and files

1. In Linode DNS, create an A record for `bonsai` pointing to the VPS. Only add an AAAA record if the VPS serves IPv6. Allow inbound TCP 80 and 443 in both firewalls. Keep your existing SSH access and leave port 3000 closed to the Internet.
2. Clone [Bonsai from GitHub](https://github.com/johnkingsley/bonsai) into `/opt/bonsai` outside Apache’s document roots. Keep the checkout root-owned. Only trusted administrators should have write access to the checkout and repository because the backup timer runs scripts as root. For a private repository, configure read access on the VPS before cloning. Keep credentials out of the URL.
3. If the directory already contains a deployment, use the [existing installation instructions](#7-update-an-existing-installation) instead of cloning over it.
4. Confirm your hostname resolves to this VPS. If you already have a certificate, locate its full chain and private key and skip the certificate request below.

```sh
apt-get install git curl python3 util-linux
git clone --branch master https://github.com/johnkingsley/bonsai.git /opt/bonsai
cd /opt/bonsai
site=bonsai.example.org
getent ahosts "$site"
apache2ctl -S
fail2ban-client status
```

## 2. Run the production container

Use `deployment/compose` for **all production Compose commands**. It loads both YAML files and supports either Compose command name. The container runs as the Node user with a read-only root filesystem, a writable SQLite volume, no Linux capabilities, no privilege escalation and limits of one CPU, 384 MiB RAM and 80 processes. Docker rotates its own JSON logs at 5 MiB with three files.

The private Docker bridge defaults to 172.30.87.0/24. Check for an overlap with your networks before starting. If needed, put both `BONSAI_SUBNET=172.30.88.0/24` and `BONSAI_GATEWAY=172.30.88.1` in /opt/bonsai/.env using an unused range. The production overlay always sets SECURE_COOKIE=1.

```sh
deployment/compose config
deployment/compose up -d --build
deployment/compose ps
curl -fsS -H 'X-Bonsai-Client-IP: 127.0.0.1' http://127.0.0.1:3000/ >/dev/null
```

Use the same project name and directory for future upgrades to retain the volume. For an existing standalone Compose 1.29 container use the update sequence below to avoid ContainerConfig errors. Do not run a second instance on the same data volume.

## 3. Apache and HTTPS

The template is for a dedicated site. Check that the file name and hostname are unused first. The initial HTTP-only configuration serves certificate challenges and redirects other requests to HTTPS. The final configuration proxies the entire HTTPS site to Bonsai. The other Apache virtual hosts remain separate.

```sh
apt-get install certbot
a2enmod ssl headers rewrite proxy proxy_http
install -d -m 755 /var/www/bonsai-acme
conf=/etc/apache2/sites-available/bonsai.conf
sed -e '/^<VirtualHost \*:443>/,$d' -e "s/bonsai.example.org/$site/g" deployment/apache.conf >"$conf"
a2ensite bonsai
apache2ctl configtest && systemctl reload apache2
certbot certonly --webroot -w /var/www/bonsai-acme -d "$site"
```

Check `certbot certificates` for the issued paths. Adjust the template paths if your certificate uses a different directory. The following installs the complete site and a renewal hook for Apache.

```sh
sed "s/bonsai.example.org/$site/g" deployment/apache.conf >"$conf"
apache2ctl configtest && systemctl reload apache2
install -d /etc/letsencrypt/renewal-hooks/deploy
printf '%s\n' '#!/bin/sh' 'apache2ctl configtest && systemctl reload apache2' > /etc/letsencrypt/renewal-hooks/deploy/bonsai-apache
chmod 755 /etc/letsencrypt/renewal-hooks/deploy/bonsai-apache
systemctl enable --now certbot.timer
curl -fsS "https://$site/" >/dev/null
```

The TLS host sets HSTS for this hostname for a year. Keep its certificate and renewals working. The application expects Apache to overwrite X-Bonsai-Client-IP using the TCP peer and accepts it only from the configured Docker gateway. Requests missing this header in production get HTTP 403. If every request fails, check the host's Docker bridge address and Apache modules. Never publish the backend on all network interfaces. If you later add another proxy, revisit both IP handling and firewall enforcement first.

For optional WebRTC relaying, follow the [private TURN setup](turn.md) after HTTPS is working.

## 4. Enable the Bonsai Fail2ban jail

**Scope:** The jail requests a block on ports 80 and 443. With a standard multiport firewall action this affects every site on those ports for that IP, including other Apache sites on the VPS. The installed Fail2ban action determines final scope. Check existing action overrides and allowlists first. Players behind the same public IP share a limit. Keep your management connection open while verifying the configuration.

The server labels security events using fixed strings. Apache writes only a timestamp, event and its own TCP peer address to /var/log/apache2/bonsai-security.log. Fail2ban watches this file via polling even if other jails use systemd. Credentials, invitation tokens and game codes are excluded. Check the existing Apache logrotate rule covers /var/log/apache2/*.log.

```sh
deployment/test-filter.sh
test -f /var/log/apache2/bonsai-security.log
install -m 644 deployment/bonsai.conf /etc/fail2ban/filter.d/bonsai.conf
install -m 644 deployment/bonsai.local /etc/fail2ban/jail.d/bonsai.local
fail2ban-client -t && fail2ban-client reload
fail2ban-client status bonsai
```

The sample test expects three matches and five intentional nonmatches. **Eight failed login, registration or guest recovery attempts combined within ten minutes trigger a one-hour ban.** Successful actions, access denials, malformed requests and throttling events are logged separately from the ban count. Normal game moves and polling do not count. Adjust maxretry, findtime and bantime in the jail file as needed.

From a remote browser, try **one** incorrect sign-in, then check that the recorded address is the browser's public IP. Check the jail's action and the VPS firewall separately. Do not repeatedly test from your own management address.

```sh
tail /var/log/apache2/bonsai-security.log
fail2ban-regex /var/log/apache2/bonsai-security.log /etc/fail2ban/filter.d/bonsai.conf
fail2ban-client status bonsai
fail2ban-client get bonsai actions
# Replace this example with the actual address to remove a ban
fail2ban-client set bonsai unbanip 192.0.2.1
```

The app independently limits requests per IP in memory. The pairs below give initial burst capacity and refill per minute. Exhaustion returns HTTP 429 with Retry-After. The counters reset when the process restarts.

| Requests | Burst | Refill per minute |
|---|---:|---:|
| All requests, including polls | 240 | 1,200 |
| Login and registration | 20 | 20 |
| Room creation | 12 | 12 |
| Join and seat recovery | 30 | 30 |
| Requests without a session | 40 | 40 |
| Other actions, including play | 90 | 120 |

## 5. Create your admin account

For a fresh deployment, substitute your own address. Open the printed link privately and register. Skip this step when migrating a database that already has an admin.

```sh
deployment/compose exec bonsai node server.js invite-admin you@example.org "https://$site"
```

Sign in through the public HTTPS site to create invitations and schedule games.

## 6. Backups

The timer runs daily at approximately 03:15 VPS time and catches missed runs. It uses SQLite VACUUM INTO to include committed transactions while the game is running. It verifies the host copy before publishing it and removes snapshots older than 14 days after successful backups. It needs space for a temporary full copy on the data volume and another in the backup directory.

```sh
install -m 644 deployment/bonsai-backup.{service,timer} /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now bonsai-backup.timer
systemctl start bonsai-backup.service
systemctl list-timers bonsai-backup.timer
journalctl -u bonsai-backup.service -n 20
ls -lh /var/backups/bonsai/
```

Manual backup command: `deployment/backup.sh`. Snapshots include password hashes, active sessions, invitation records and game state. Keep them private. These are local snapshots. Copy them to encrypted off-site storage to protect against loss of the VPS.

### Restore a snapshot

Choose the snapshot explicitly. This replaces application data, including active sessions, with the saved state. Existing invitations or sessions may become valid again. Take a fresh backup first if possible. Stop the timer and service before restoring. The commands assume rootful Docker on this VPS with its normal local volume driver.

```sh
cd /opt/bonsai
snapshot=/var/backups/bonsai/bonsai-YYYYMMDDTHHMMSSZ.db
test -f "$snapshot" || exit 1
systemctl stop bonsai-backup.timer
deployment/backup.sh
container=$(deployment/compose ps -q bonsai)
volume=$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Source}}{{end}}{{end}}' "$container")
test -f "$volume/bonsai.db" || exit 1
deployment/compose stop bonsai || exit 1
python3 - "$snapshot" "$volume/bonsai.db" <<'PY'
import pathlib, sqlite3, sys
src = sqlite3.connect(pathlib.Path(sys.argv[1]).as_uri()+'?mode=ro', uri=True)
if src.execute('PRAGMA integrity_check').fetchall() != [('ok',)]:
    raise SystemExit('Invalid snapshot')
for table in ('users', 'sessions', 'registration_invites', 'rooms'):
    src.execute('SELECT 1 FROM '+table+' LIMIT 1')
dst = sqlite3.connect(sys.argv[2])
src.backup(dst)
dst.close()
src.close()
PY
```

After a successful restore, run `deployment/compose up -d`, check your accounts and games, then `systemctl start bonsai-backup.timer`.

## 7. Update an existing installation

After pushing a release to GitHub’s `master` branch, run this on the VPS from any directory. Use the same account and Compose project settings as the initial deployment.

```sh
sudo /opt/bonsai/deployment/update.sh
```

The updater fetches `origin/master`, takes a verified backup of the running database, fast-forwards the checkout, and builds the production image with a fresh base image check. It then replaces Bonsai and the optional TURN container when enabled and checks the local HTTP endpoint. There is a brief interruption. The named volume and local `.env` are preserved. Running it again at the same commit still rebuilds and restarts the service.

The script stops if the checkout has local changes, is on another branch, or cannot fast-forward. Check `git status` to investigate. If the fetch, backup or build fails, the running container stays online. If startup fails, inspect `deployment/compose logs --tail=50 bonsai` and rerun the updater after fixing the issue. If the container is stopped, start it with `deployment/compose up -d --no-build bonsai` before retrying so the live backup can run.

Review any deployment files listed at the end. Reapply changed Apache, Fail2ban and timer files using the sections above. Verify the public site with `curl -fsS https://bonsai.example.org/ -o /dev/null` using your actual hostname. Never use `down -v` on a deployment whose game data you want to keep.

### First update of an older Git checkout

If the checkout predates the updater, confirm it is clean and on `master`, then fetch the script once.

```sh
cd /opt/bonsai
git status
git pull --ff-only origin master
deployment/update.sh
```

### Switch an existing non-Git installation to Git

With the existing container running, take a backup and clone beside the old directory. Keep the final path and Compose project name the same so Docker finds the existing volume. Use unused paths for the new checkout and saved copy. Review any local changes and transfer only the settings you need before swapping directories.

```sh
(
  set -eu
  cd /opt
  test ! -e bonsai-previous
  test ! -e bonsai-new
  bonsai/deployment/backup.sh
  git clone --branch master https://github.com/johnkingsley/bonsai.git bonsai-new
  test -x bonsai-new/deployment/update.sh
  if [ -f bonsai/.env ]; then install -m 600 bonsai/.env bonsai-new/.env; fi
  mv -T bonsai bonsai-previous
  if ! mv -T bonsai-new bonsai; then
    mv -T bonsai-previous bonsai
    exit 1
  fi
  bonsai/deployment/update.sh
)
```

Keep the previous directory private because it may contain configuration secrets.

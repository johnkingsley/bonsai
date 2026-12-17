#!/bin/sh
# Take a live SQLite snapshot. The backup directory stays outside the container.
set -eu
umask 077
cd "$(dirname "$0")"
dest=${BACKUP_DIR:-/var/backups/bonsai}
case "$dest" in /*) ;; *) echo 'BACKUP_DIR must be absolute' >&2; exit 1;; esac
mkdir -p "$dest"
if [ -L "$dest" ] || [ "$(stat -c %u:%a "$dest")" != "$(id -u):700" ]; then
  echo 'Use a private, owned backup directory with permissions 0700' >&2
  exit 1
fi
exec 9>"$dest/.backup.lock"
flock -n 9 || { echo 'Backup already running' >&2; exit 1; }
tmp=$(mktemp "$dest/.partial.XXXXXXXX")
trap 'rm -f "$tmp"' EXIT
out="$dest/bonsai-$(date -u +%Y%m%dT%H%M%SZ).db"

# VACUUM INTO includes committed WAL changes. Never copy a live .db alone.
./compose exec -T bonsai node --input-type=module - >"$tmp" <<'JS'
import { DatabaseSync } from 'node:sqlite'
import { createReadStream, mkdtempSync, rmSync } from 'node:fs'
import { pipeline } from 'node:stream/promises'
const db = new DatabaseSync('/data/bonsai.db', {readOnly:true})
const dir = mkdtempSync('/data/.snapshot-')
try {
  db.exec('PRAGMA busy_timeout=10000')
  db.prepare('VACUUM INTO ?').run(dir+'/snapshot.db')
  db.close()
  await pipeline(createReadStream(dir+'/snapshot.db'),process.stdout)
} finally {
  rmSync(dir,{recursive:true,force:true})
}
JS

# Check the actual bytes received on the host before publishing or pruning.
python3 - "$tmp" <<'PY'
import sqlite3, sys
db = sqlite3.connect(sys.argv[1])
if db.execute('PRAGMA integrity_check').fetchall() != [('ok',)]:
    raise SystemExit('Snapshot failed integrity check')
for table in ('users', 'sessions', 'registration_invites', 'rooms'):
    db.execute('SELECT 1 FROM '+table+' LIMIT 1')
db.close()
PY
mv "$tmp" "$out"
find "$dest" -maxdepth 1 -type f -name 'bonsai-????????T??????Z.db' -mtime +13 -delete
echo "Verified $out"

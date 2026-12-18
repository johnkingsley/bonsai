#!/usr/bin/env bash
# Update an existing production checkout, keeping the Compose project and data volume.
set -euo pipefail
cd "$(dirname "$0")/.."

fail() {
  echo "Bonsai update failed: $*" >&2
  exit 1
}

# Parse the whole function before Git potentially replaces this script.
main() {
  local previous target status endpoint
  for tool in git docker curl flock python3; do
    command -v "$tool" >/dev/null || fail "Missing command: $tool"
  done

  exec 9>"$(git rev-parse --git-path bonsai-update.lock)"
  flock -n 9 || fail "Another update is running."
  [[ $(git branch --show-current) == master ]] || fail "Expected the master branch."
  status=$(git status --porcelain)
  [[ -z "$status" ]] || fail "Review local changes with git status before updating."

  previous=$(git rev-parse HEAD)
  git fetch origin refs/heads/master
  target=$(git rev-parse --verify 'FETCH_HEAD^{commit}')
  git merge-base --is-ancestor "$previous" "$target" ||
    fail "Local history differs from origin/master. Resolve it manually."

  echo "Backing up the running database before updating ${previous:0:12} to ${target:0:12}."
  deployment/backup.sh
  git merge --ff-only --no-overwrite-ignore "$target"
  deployment/compose config -q
  local services=(bonsai)
  if [[ -f .turn/enabled ]]; then services+=(turn); fi
  deployment/compose build --pull "${services[@]}"

  # Standalone Compose 1.29 can fail to recreate an existing container.
  # Remove only the stopped services, leaving the named volume attached to the project.
  deployment/compose stop "${services[@]}"
  deployment/compose rm -f "${services[@]}"
  deployment/compose up -d --no-build "${services[@]}"
  endpoint=$(deployment/compose port bonsai 3000)
  [[ "$endpoint" == 127.0.0.1:* ]] || fail "Expected a loopback port, got $endpoint."
  if ! curl --noproxy '*' -fsS --max-time 5 --retry 10 --retry-delay 1 --retry-connrefused \
    -H 'X-Bonsai-Client-IP: 127.0.0.1' "http://$endpoint/" -o /dev/null; then
    fail "Health check failed. Inspect deployment/compose logs --tail=50 bonsai."
  fi

  echo "Bonsai is running at commit ${target:0:12}."
  git diff --name-only "$previous" "$target" -- deployment/
}

main

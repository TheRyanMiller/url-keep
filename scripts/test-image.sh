#!/usr/bin/env bash
set -euo pipefail
export KEEP_PORT=18419 X_THREADS=false
unset PUBLIC_ORIGIN PUBLIC_SHARING TRUST_PROXY NARRATION_SERVICE_ORIGIN NARRATION_SERVICE_TOKEN
origin="http://localhost:$KEEP_PORT"
compose() { docker compose --env-file /dev/null -p "keep-test-$$" "$@"; }
tmp=$(mktemp -d)
trap 'compose down --volumes --remove-orphans; rm -rf "$tmp"' EXIT
compose up --build --wait --wait-timeout 120
curl -fsS "$origin/api/ready"
curl -fsS "$origin/" | grep -qi '<!doctype html>'
link=$(compose exec -T keep url-keep setup --link)
[[ $link == "$origin/login#setup=uk_"* ]]
code=${link#*#setup=}
curl -fsS "$origin/api/auth/redeem" \
  -H "Origin: $origin" -H 'X-URL-Keep: 1' -H 'Content-Type: application/json' \
  -d "{\"email\":\"test@example.org\",\"password\":\"test passphrase\",\"code\":\"$code\"}"
instance=$(curl -fsS "$origin/api/instance")
grep -q '"setup_required":false' <<<"$instance"
grep -q '"x_threads":false' <<<"$instance"
if compose logs keep | grep -qE 'uk_[a-f0-9]{64}'; then exit 1; fi
compose exec -T keep url-keep backup /data/test.sqlite
compose up --force-recreate --wait --wait-timeout 120
test "$instance" = "$(curl -fsS "$origin/api/instance")"
compose cp keep:/data/test.sqlite "$tmp/backup.sqlite"
compose run --rm --no-deps -T -e DATA_DIR=/data/restored keep restore - < "$tmp/backup.sqlite"
compose exec -T -e DATA_DIR=/data/restored keep url-keep doctor

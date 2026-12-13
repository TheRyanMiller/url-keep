#!/usr/bin/env bash
set -euo pipefail
export KEEP_PORT=18419 PUBLIC_ORIGIN=http://127.0.0.1:18419
compose() { docker compose --env-file /dev/null -p "keep-test-$$" "$@"; }
trap 'compose down --volumes --remove-orphans' EXIT
compose up --build --wait --wait-timeout 120
curl -fsS "$PUBLIC_ORIGIN/api/ready"
code=$(compose exec -T keep url-keep setup)
curl -fsS "$PUBLIC_ORIGIN/api/auth/redeem" \
  -H "Origin: $PUBLIC_ORIGIN" -H 'X-URL-Keep: 1' -H 'Content-Type: application/json' \
  -d "{\"email\":\"test@example.org\",\"password\":\"test passphrase\",\"code\":\"$code\"}"
instance=$(curl -fsS "$PUBLIC_ORIGIN/api/instance")
grep -q '"setup_required":false' <<<"$instance"
compose exec -T keep url-keep backup /data/test.sqlite
compose up --force-recreate --wait --wait-timeout 120
test "$instance" = "$(curl -fsS "$PUBLIC_ORIGIN/api/instance")"
compose exec -T -e DATA_DIR=/data/restored keep url-keep restore /data/test.sqlite
compose exec -T -e DATA_DIR=/data/restored keep url-keep doctor

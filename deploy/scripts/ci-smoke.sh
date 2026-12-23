#!/usr/bin/env bash
# Uses disposable resources only. No deployment or remote secrets.
set -Eeuo pipefail
umask 077
cd "$(dirname -- "${BASH_SOURCE[0]}")/../.."

work=$(mktemp -d)
project="sw-ci-${GITHUB_RUN_ID:-$$}-$RANDOM"
volume="$project-data"
network="$project-proxy"
app_container="$project-app"
db_container="$project-db"
env_file="$work/production.env"
cat > "$env_file" <<ENV
COMPOSE_PROJECT_NAME=$project
APP_IMAGE_TAG=$project
APP_CONTAINER_NAME=$app_container
DB_CONTAINER_NAME=$db_container
POSTGRES_VOLUME_NAME=$volume
PROXY_NETWORK_NAME=$network
POSTGRES_DB=mendo_finanzas_ci
POSTGRES_USER=ci_user
POSTGRES_PASSWORD=ci_password_only
DATABASE_URL=postgresql://ci_user:ci_password_only@postgres:5432/mendo_finanzas_ci?schema=public
APP_URL=https://sharedwallet-ci.example.invalid
SESSION_SECRET=ci_smoke_only_not_a_production_secret_123456789
MFA_ENCRYPTION_KEY=$(openssl rand -base64 32)
RESEND_API_KEY=ci_fake_key_no_email_sent
EMAIL_FROM='CI <ci@example.invalid>'
ENV

compose=(docker compose --env-file "$env_file" -f deploy/compose.production.yml)
cleanup() {
  status=$?
  if [[ $status -ne 0 ]]; then
    "${compose[@]}" ps || true
    "${compose[@]}" logs --tail 50 app postgres || true
  fi
  "${compose[@]}" down --remove-orphans || true
  docker volume rm "$volume" >/dev/null 2>&1 || true
  docker network rm "$network" >/dev/null 2>&1 || true
  rm -rf -- "$work"
}
trap cleanup EXIT

docker volume create "$volume"
docker network create "$network"
"${compose[@]}" config --quiet
"${compose[@]}" build app migrate
"${compose[@]}" up -d --wait --wait-timeout 120 postgres
"${compose[@]}" run --rm --no-deps migrate
# The same command must succeed on a database already migrated.
"${compose[@]}" run --rm --no-deps migrate
"${compose[@]}" up -d --no-deps --wait --wait-timeout 120 app

# Runtime must be unprivileged, with no Prisma CLI or other development dependencies.
"${compose[@]}" exec -T app node --input-type=module -e '
  import assert from "node:assert/strict";
  import { existsSync } from "node:fs";
  assert.notEqual(process.getuid(), 0);
  assert.equal(existsSync("/app/node_modules/.bin/prisma"), false);
  assert.equal(existsSync("/app/node_modules/eslint"), false);
  assert.equal(existsSync("/app/.env"), false);
  const response = await fetch("http://127.0.0.1:3000/health");
  assert.equal(response.status, 200);
  assert.equal((await response.json()).database, "up");
  const login = await fetch("http://127.0.0.1:3000/auth/login");
  assert.equal(login.status, 200);
  assert.match(await login.text(), /Iniciar sesión/);
'
[[ "$(docker inspect -f '{{.HostConfig.ReadonlyRootfs}}' "$app_container")" == true ]]
[[ "$(docker inspect -f '{{len .HostConfig.PortBindings}}' "$app_container")" == 0 ]]
[[ "$(docker inspect -f '{{len .HostConfig.PortBindings}}' "$db_container")" == 0 ]]

# Insert one isolated CI fixture to verify the actual contents survive a round trip.
"${compose[@]}" exec -T postgres psql -X -v ON_ERROR_STOP=1 -U ci_user -d mendo_finanzas_ci \
  -c "INSERT INTO users (name,email,password_hash,status) VALUES ('CI backup fixture','backup@example.invalid','not-a-real-password-hash',0);"

export DB_CONTAINER_NAME="$db_container"
export BACKUP_DB_NAME=mendo_finanzas_ci
export BACKUP_DIR="$work/backups"
export BACKUP_RETENTION_DAYS=30
bash deploy/scripts/backup.sh
backup=$(find "$BACKUP_DIR" -mindepth 1 -maxdepth 1 -type d -name 'sharedwallet-*' -print -quit)
test -n "$backup"
bash deploy/scripts/backup-status.sh
bash deploy/scripts/verify-restore.sh "$backup" | tee "$work/restore.log"
grep -Fx 'users=1' "$work/restore.log"
grep -Fx 'transactions=0' "$work/restore.log"
APP_CONTAINER_NAME="$app_container" PROXY_NETWORK_NAME="$network" POSTGRES_VOLUME_NAME="$volume" COMPOSE_PROJECT_NAME="$project" bash deploy/scripts/preflight.sh

# Retention must not run after a failed backup or delete unrelated/incomplete sets.
old="$BACKUP_DIR/sharedwallet-20000101T000000Z-ABCDEFGH"
cp -a -- "$backup" "$old"
touch -d '40 days ago' "$old"
mkdir "$BACKUP_DIR/unrelated" "$BACKUP_DIR/sharedwallet-20000101T000000Z-IJKLMNOP"
touch -d '40 days ago' "$BACKUP_DIR/sharedwallet-20000101T000000Z-IJKLMNOP"
if BACKUP_DB_NAME=wrong_database bash deploy/scripts/backup.sh; then
  echo "Backup unexpectedly accepted the incorrect database." >&2
  exit 1
fi
test -d "$old"
test -z "$(find "$BACKUP_DIR" -mindepth 1 -maxdepth 1 -type d -name '.partial.*' -print -quit)"
bash deploy/scripts/backup.sh
test ! -e "$old"
test -d "$BACKUP_DIR/unrelated"
test -d "$BACKUP_DIR/sharedwallet-20000101T000000Z-IJKLMNOP"

# A modified archive must be rejected before creating any restore container.
cp -a -- "$backup" "$work/corrupt"
printf 'corrupted' >> "$work/corrupt/database.dump"
if bash deploy/scripts/verify-restore.sh "$work/corrupt"; then
  echo "Corrupted archive was incorrectly accepted." >&2
  exit 1
fi
[[ -z "$(docker ps -aq --filter label=sharedwallet.purpose=restore-verification)" ]] || {
  echo "Disposable restore container was not cleaned up." >&2
  exit 1
}
echo "Production Docker build, migrations, health, backup and restore smoke test passed."

#!/usr/bin/env bash
# Restores only into a NEW, network-isolated, disposable PostgreSQL container.
# Never points pg_restore at the application database.
set -Eeuo pipefail
umask 077

if [[ $# -ne 1 || ! -d "$1" ]]; then
  echo "Usage: bash deploy/scripts/verify-restore.sh /absolute/path/to/backup-set" >&2
  exit 2
fi
backup_dir=$(cd -- "$1" && pwd -P)
dump="$backup_dir/database.dump"
checksum="$backup_dir/database.dump.sha256"
[[ -s "$dump" && -f "$checksum" ]] || { echo "Incomplete backup set." >&2; exit 1; }

# Validate a fixed filename rather than allowing arbitrary paths in a checksum file.
read -r expected_name_hash expected_filename extra < "$checksum"
[[ "$expected_name_hash" =~ ^[0-9a-f]{64}$ && "$expected_filename" == database.dump && -z "$extra" ]] || {
  echo "Invalid checksum file." >&2
  exit 1
}
actual_hash=$(sha256sum "$dump")
[[ "${actual_hash%% *}" == "$expected_name_hash" ]] || { echo "Checksum mismatch." >&2; exit 1; }

image=${RESTORE_POSTGRES_IMAGE:-postgres:17-alpine}
container=$(docker run --detach --rm --network none --pull never \
  --label sharedwallet.purpose=restore-verification \
  -e POSTGRES_USER=restore_admin -e POSTGRES_DB=restore_check \
  -e POSTGRES_HOST_AUTH_METHOD=trust "$image")
trap 'docker rm -fv "$container" >/dev/null 2>&1 || true' EXIT

ready=false
for ((attempt=1; attempt<=60; attempt++)); do
  if docker exec "$container" pg_isready -h 127.0.0.1 -U restore_admin -d restore_check >/dev/null 2>&1; then
    ready=true
    break
  fi
  sleep 1
done
[[ "$ready" == true ]] || { echo "Restore container did not become ready." >&2; exit 1; }

docker exec -i "$container" pg_restore --exit-on-error --single-transaction \
  --no-owner --no-privileges --username=restore_admin --dbname=restore_check < "$dump"

# Confirm the expected application schema, without displaying financial or user data.
result=$(docker exec "$container" psql -X -At -v ON_ERROR_STOP=1 -U restore_admin -d restore_check -c "
  SELECT CASE WHEN to_regclass('public.users') IS NOT NULL
    AND to_regclass('public.households') IS NOT NULL
    AND to_regclass('public.accounts') IS NOT NULL
    AND to_regclass('public.transactions') IS NOT NULL
    AND to_regclass('public.budgets') IS NOT NULL
    AND to_regclass('public._prisma_migrations') IS NOT NULL
    THEN 'ok' ELSE 'missing_schema' END;
")
[[ "$result" == ok ]] || { echo "Restored database is missing application tables." >&2; exit 1; }
# Reading counts also exercises the restored data, without printing row contents.
docker exec "$container" psql -X -At -v ON_ERROR_STOP=1 -U restore_admin -d restore_check -c "
  SELECT 'users=' || count(*) FROM public.users
  UNION ALL SELECT 'households=' || count(*) FROM public.households
  UNION ALL SELECT 'transactions=' || count(*) FROM public.transactions;
"
echo "Restore verification succeeded in an isolated disposable database."

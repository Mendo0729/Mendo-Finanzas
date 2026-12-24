#!/usr/bin/env bash
# Logical backup of an already running PostgreSQL 17 container.
set -Eeuo pipefail
umask 077

db_container=${DB_CONTAINER_NAME:-mendo-finanzas-db}
db_name=${BACKUP_DB_NAME:-mendo_finanzas}
backup_root=${BACKUP_DIR:?Set BACKUP_DIR to a private absolute path outside the repository}
retention_days=${BACKUP_RETENTION_DAYS:-30}

[[ "$backup_root" = /* && "$backup_root" != / && ! -L "$backup_root" ]] || {
  echo "BACKUP_DIR must be an absolute, non-symlink directory." >&2
  exit 1
}
[[ "$retention_days" =~ ^[1-9][0-9]{0,3}$ ]] || {
  echo "BACKUP_RETENTION_DAYS must be a positive integer." >&2
  exit 1
}
mkdir -p -m 700 -- "$backup_root"
[[ -O "$backup_root" && "$(stat -c %a -- "$backup_root")" == 700 ]] || {
  echo "Backup directory must belong to the current user and have mode 700." >&2
  exit 1
}

backup_root=$(cd -- "$backup_root" && pwd -P)
repo_root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd -P)
case "$backup_root/" in
  "$repo_root/"*) echo "Store backups outside the Git repository." >&2; exit 1 ;;
esac

exec 9>"$backup_root/.backup.lock"
flock -n 9 || { echo "A backup is already running." >&2; exit 1; }

temp_dir=$(mktemp -d "$backup_root/.partial.XXXXXXXX")
trap 'rm -rf -- "$temp_dir"' EXIT

# The database name is passed as an argument, never evaluated as shell code.
docker exec "$db_container" sh -ec '
  test "${POSTGRES_DB:?POSTGRES_DB missing}" = "$1"
  export PGPASSWORD="${POSTGRES_PASSWORD:?POSTGRES_PASSWORD missing}"
  exec pg_dump --format=custom --no-owner --no-privileges \
    --username="${POSTGRES_USER:?POSTGRES_USER missing}" --dbname="$1"
' sh "$db_name" > "$temp_dir/database.dump"

test -s "$temp_dir/database.dump"
# Validates archive header and table of contents; not a substitute for restoring it.
docker exec -i "$db_container" pg_restore --list < "$temp_dir/database.dump" > /dev/null
(
  cd "$temp_dir"
  sha256sum database.dump > database.dump.sha256
)
printf 'database=%s\ncreated_utc=%s\nformat=postgres-custom\n' \
  "$db_name" "$(date -u +%FT%TZ)" > "$temp_dir/metadata.txt"

# Publish all files together, atomically on the same filesystem.
suffix=${temp_dir##*.}
destination="$backup_root/sharedwallet-$(date -u +%Y%m%dT%H%M%SZ)-$suffix"
mv --no-clobber -T -- "$temp_dir" "$destination"
test ! -e "$temp_dir" || { echo "Backup destination collision." >&2; exit 1; }
trap - EXIT

# Only prune backup sets produced by this script, after a successful fresh backup.
while IFS= read -r -d '' old; do
  [[ -f "$old/database.dump" && -f "$old/database.dump.sha256" && -f "$old/metadata.txt" ]] || continue
  rm -rf -- "$old"
done < <(find "$backup_root" -mindepth 1 -maxdepth 1 -type d \
  -regextype posix-extended -regex '.*/sharedwallet-[0-9]{8}T[0-9]{6}Z-[A-Za-z0-9]{8}' \
  -mtime "+$retention_days" -print0)

printf 'Backup created: %s\n' "$destination"

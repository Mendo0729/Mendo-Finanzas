#!/usr/bin/env bash
# Checks that the latest backup exists, is recent, and matches its checksum.
set -Eeuo pipefail
backup_root=${BACKUP_DIR:?Set BACKUP_DIR}
max_hours=${MAX_BACKUP_AGE_HOURS:-26}
[[ "$max_hours" =~ ^[1-9][0-9]{0,3}$ ]] || { echo "Invalid MAX_BACKUP_AGE_HOURS." >&2; exit 1; }
[[ -d "$backup_root" ]] || { echo "Backup directory not found." >&2; exit 1; }

# Backup names contain UTC timestamps, so lexicographic sorting orders them.
latest=$(find "$backup_root" -mindepth 1 -maxdepth 1 -type d \
  -regextype posix-extended -regex '.*/sharedwallet-[0-9]{8}T[0-9]{6}Z-[A-Za-z0-9]{8}' \
  -printf '%f\n' | LC_ALL=C sort | tail -n 1)
[[ -n "$latest" ]] || { echo "No completed backup found." >&2; exit 1; }
dir="$backup_root/$latest"
[[ -s "$dir/database.dump" && -f "$dir/database.dump.sha256" ]] || { echo "Latest backup incomplete." >&2; exit 1; }
age=$(( $(date +%s) - $(stat -c %Y "$dir/database.dump") ))
[[ $age -ge 0 && $age -le $((max_hours * 3600)) ]] || {
  echo "Latest backup is older than the permitted limit." >&2
  exit 1
}
read -r hash name extra < "$dir/database.dump.sha256"
[[ "$hash" =~ ^[0-9a-f]{64}$ && "$name" == database.dump && -z "$extra" ]] || {
  echo "Invalid backup checksum format." >&2; exit 1;
}
actual=$(sha256sum "$dir/database.dump")
[[ "${actual%% *}" == "$hash" ]] || { echo "Backup checksum mismatch." >&2; exit 1; }
printf 'Latest backup OK: %s (%s minutes old)\n' "$latest" "$((age / 60))"

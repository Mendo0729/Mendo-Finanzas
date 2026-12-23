#!/usr/bin/env bash
# Read-only inventory of the existing deployment. Does not print environment secrets.
set -Eeuo pipefail

app=${APP_CONTAINER_NAME:-mendo-finanzas-app}
db=${DB_CONTAINER_NAME:-mendo-finanzas-db}

app_project=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' "$app")
db_project=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' "$db")
[[ -n "$app_project" && "$app_project" != '<no value>' && "$app_project" == "$db_project" ]] || {
  echo "Existing containers do not share a recognizable Compose project." >&2
  exit 1
}
[[ "$(docker inspect -f '{{index .Config.Labels "com.docker.compose.service"}}' "$app")" == app ]]
[[ "$(docker inspect -f '{{index .Config.Labels "com.docker.compose.service"}}' "$db")" == postgres ]]

mount=$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}{{.Type}}|{{.Name}}{{end}}{{end}}' "$db")
[[ "$mount" == volume\|* && -n "${mount#volume|}" ]] || {
  echo "The existing database does not use the expected named data volume. Stop and review." >&2
  exit 1
}
volume=${mount#volume|}
docker volume inspect "$volume" -f '{{.Name}}' >/dev/null
pgdata=$(docker exec "$db" printenv PGDATA)
[[ "$pgdata" == /var/lib/postgresql/data ]] || {
  echo "Existing PGDATA differs from the template. Stop and review." >&2
  exit 1
}
pg_version=$(docker exec "$db" postgres --version)
[[ "$pg_version" =~ PostgreSQL\)\ 17\. ]] || { echo "Expected PostgreSQL 17." >&2; exit 1; }

if [[ -n "${POSTGRES_VOLUME_NAME:-}" && "$POSTGRES_VOLUME_NAME" != "$volume" ]]; then
  echo "POSTGRES_VOLUME_NAME does not match the live database volume." >&2
  exit 1
fi
if [[ -n "${COMPOSE_PROJECT_NAME:-}" && "$COMPOSE_PROJECT_NAME" != "$app_project" ]]; then
  echo "COMPOSE_PROJECT_NAME does not match the live deployment." >&2
  exit 1
fi

proxy=${PROXY_NETWORK_NAME:-proxy}
docker network inspect "$proxy" -f '{{.Name}}' >/dev/null
docker inspect -f '{{range $name, $value := .NetworkSettings.Networks}}{{println $name}}{{end}}' "$app" | grep -Fxq "$proxy" || {
  echo "The web container is not connected to the expected proxy network." >&2
  exit 1
}

printf 'COMPOSE_PROJECT_NAME=%s\nPOSTGRES_VOLUME_NAME=%s\nPROXY_NETWORK_NAME=%s\n' "$app_project" "$volume" "$proxy"
printf 'PostgreSQL: %s\n' "$pg_version"
printf 'Application image ID: %s\n' "$(docker inspect -f '{{.Image}}' "$app")"
printf 'Database image ID: %s\n' "$(docker inspect -f '{{.Image}}' "$db")"
docker image inspect "$(docker inspect -f '{{.Image}}' "$db")" -f '{{range .RepoDigests}}{{println .}}{{end}}'
for container in "$app" "$db"; do
  docker inspect -f '{{.Name}}: {{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}' "$container"
done
echo "Inventory complete. No containers or volumes were changed."

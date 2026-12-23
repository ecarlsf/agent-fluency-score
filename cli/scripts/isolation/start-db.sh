#!/usr/bin/env bash
# Starts the study's dedicated PostgreSQL server in a container.
#   - Image pinned by digest (PostgreSQL 14.15).
#   - Timezone: UTC for the server, its logs and new sessions (stated here,
#     not left to the image default). Pre-flight checks it.
#   - Port published on 127.0.0.1 only, for the harness on the host.
#   - Attempt and app containers reach it on the Docker network "appnet" as
#     "db:5432". Names that the agent can see (host "db", network "appnet",
#     container "appdb") are neutral: no study, tool or task name.
#   - The admin password is read from $AFS_ISO_PG_PASSWORD_FILE (default:
#     ~/.config/afs-iso/pg-admin-password); it is created if missing. It never
#     enters an attempt container.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
NAME="${AFS_ISO_PG_NAME:-appdb}"
NETWORK="${AFS_ISO_NETWORK:-appnet}"
PORT="${AFS_ISO_PG_PORT:-55432}"
IMAGE="postgres:14.15-bookworm@sha256:2a453914efff6156786247b2399e6f9f18d7fc37e1ca5574a23aba172cf37d3e"
PWFILE="${AFS_ISO_PG_PASSWORD_FILE:-$HOME/.config/afs-iso/pg-admin-password}"
if [ ! -s "$PWFILE" ]; then
  mkdir -p "$(dirname "$PWFILE")"; (umask 077; openssl rand -hex 24 > "$PWFILE")
fi
docker network inspect "$NETWORK" >/dev/null 2>&1 || docker network create --label afs.iso=1 "$NETWORK" >/dev/null
if docker container inspect "$NAME" >/dev/null 2>&1; then echo "$NAME already exists"; exit 0; fi
docker run -d --name "$NAME" --label afs.iso=1 --hostname db --network "$NETWORK" --network-alias db \
  -p "127.0.0.1:$PORT:5432" \
  -e TZ=UTC -e PGTZ=UTC \
  -e POSTGRES_PASSWORD_FILE=/run/afs/pw -v "$PWFILE:/run/afs/pw:ro" \
  -e POSTGRES_INITDB_ARGS="--auth-host=scram-sha-256" \
  -v "$HERE/pg_hba.conf:/etc/pg/pg_hba.conf:ro" \
  "$IMAGE" -c hba_file=/etc/pg/pg_hba.conf -c password_encryption=scram-sha-256 \
  -c timezone=UTC -c log_timezone=UTC >/dev/null
for _ in $(seq 1 30); do docker exec "$NAME" pg_isready -U postgres -h 127.0.0.1 >/dev/null 2>&1 && break; sleep 1; done
echo "admin URL: postgresql://postgres:<password in $PWFILE>@127.0.0.1:$PORT/postgres"

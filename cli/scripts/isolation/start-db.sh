#!/usr/bin/env bash
# Starts the study's dedicated PostgreSQL server in a container.
#   - Image pinned to PostgreSQL 14.15.
#   - Port published on 127.0.0.1 only, for the harness on the host.
#   - Attempt containers reach it on the Docker network "afs_iso_net" as "afs-iso-pg:5432".
#   - The admin password is read from $AFS_ISO_PG_PASSWORD_FILE (default:
#     ~/.config/afs-iso/pg-admin-password); it is created if missing. It never
#     enters an attempt container.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
NAME="${AFS_ISO_PG_NAME:-afs-iso-pg}"
PORT="${AFS_ISO_PG_PORT:-55432}"
IMAGE="postgres:14.15-bookworm"
PWFILE="${AFS_ISO_PG_PASSWORD_FILE:-$HOME/.config/afs-iso/pg-admin-password}"
if [ ! -s "$PWFILE" ]; then
  mkdir -p "$(dirname "$PWFILE")"; (umask 077; openssl rand -hex 24 > "$PWFILE")
fi
docker network inspect afs_iso_net >/dev/null 2>&1 || docker network create afs_iso_net >/dev/null
if docker container inspect "$NAME" >/dev/null 2>&1; then echo "$NAME already exists"; exit 0; fi
docker run -d --name "$NAME" --network afs_iso_net -p "127.0.0.1:$PORT:5432" \
  -e POSTGRES_PASSWORD_FILE=/run/afs/pw -v "$PWFILE:/run/afs/pw:ro" \
  -e POSTGRES_INITDB_ARGS="--auth-host=scram-sha-256" \
  -v "$HERE/pg_hba.conf:/etc/afs/pg_hba.conf:ro" \
  "$IMAGE" -c hba_file=/etc/afs/pg_hba.conf -c password_encryption=scram-sha-256 >/dev/null
for _ in $(seq 1 30); do docker exec "$NAME" pg_isready -U postgres -h 127.0.0.1 >/dev/null 2>&1 && break; sleep 1; done
echo "admin URL: postgresql://postgres:<password in $PWFILE>@127.0.0.1:$PORT/postgres"

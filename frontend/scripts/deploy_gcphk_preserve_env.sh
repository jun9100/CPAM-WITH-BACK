#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'EOF'
Usage:
  deploy_gcphk_preserve_env.sh [options]

Options:
  --host <ssh-host>           SSH host alias or user@host (default: gcphk)
  --remote-dir <path>         Remote deployment directory
                              (default: /home/gcp/cpam-gcphk-clean)
  --service <name>            Docker Compose service to rebuild
                              (default: cpamc-web)
  --web-container <name>      Runtime web container name
                              (default: cpma-codex)
  --backend-container <name>  Existing CLI Proxy API container name
                              (default: cli-proxy-api)
  --skip-build                Skip local `npm run build`
  --help                      Show this help

Behavior:
  1. Builds local dist/ unless --skip-build is used
  2. Syncs only deploy-safe files:
     - dist/
     - Dockerfile
     - docker-compose.yml
     - docker/server.mjs
  3. Preserves remote runtime/config files:
     - .env
     - config.yaml
     - auths/
     - logs/
     - runtime/
  4. Rebuilds the web container only
  5. Ensures the existing backend container is attached to the current
     Compose default network so cpma-codex can reach cli-proxy-api
EOF
}

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

HOST="gcphk"
REMOTE_DIR="/home/gcp/cpam-gcphk-clean"
SERVICE_NAME="cpamc-web"
WEB_CONTAINER="cpma-codex"
BACKEND_CONTAINER="cli-proxy-api"
SKIP_BUILD=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --host)
      HOST="${2:-}"
      shift 2
      ;;
    --remote-dir)
      REMOTE_DIR="${2:-}"
      shift 2
      ;;
    --service)
      SERVICE_NAME="${2:-}"
      shift 2
      ;;
    --web-container)
      WEB_CONTAINER="${2:-}"
      shift 2
      ;;
    --backend-container)
      BACKEND_CONTAINER="${2:-}"
      shift 2
      ;;
    --skip-build)
      SKIP_BUILD=1
      shift
      ;;
    --help|-h)
      usage
      exit 0
      ;;
    *)
      echo "Unknown argument: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

require_cmd() {
  command -v "$1" >/dev/null 2>&1 || {
    echo "missing command: $1" >&2
    exit 1
  }
}

require_cmd npm
require_cmd rsync
require_cmd ssh
require_cmd scp
require_cmd basename

cd "$REPO_DIR"

if [[ "$SKIP_BUILD" -ne 1 ]]; then
  echo "[1/5] Building local dist/"
  npm run build
else
  echo "[1/5] Skipping local build"
fi

echo "[2/5] Preparing remote directories on $HOST:$REMOTE_DIR"
ssh "$HOST" "mkdir -p '$REMOTE_DIR/dist' '$REMOTE_DIR/docker'"

echo "[3/5] Syncing deploy-safe files"
rsync -az --delete "$REPO_DIR/dist/" "$HOST:$REMOTE_DIR/dist/"
rsync -az "$REPO_DIR/Dockerfile" "$HOST:$REMOTE_DIR/Dockerfile"
rsync -az "$REPO_DIR/docker-compose.yml" "$HOST:$REMOTE_DIR/docker-compose.yml"
rsync -az "$REPO_DIR/docker/server.mjs" "$HOST:$REMOTE_DIR/docker/server.mjs"

REMOTE_BASENAME="$(basename "$REMOTE_DIR")"
COMPOSE_NETWORK="${REMOTE_BASENAME}_default"

echo "[4/5] Rebuilding remote web container"
ssh "$HOST" \
  "cd '$REMOTE_DIR' && docker compose build '$SERVICE_NAME' && docker compose up -d --no-deps --force-recreate '$SERVICE_NAME'"

echo "[5/5] Verifying backend network reachability"
ssh "$HOST" "bash -s" <<EOF
set -euo pipefail
REMOTE_DIR='$REMOTE_DIR'
SERVICE_NAME='$SERVICE_NAME'
WEB_CONTAINER='$WEB_CONTAINER'
BACKEND_CONTAINER='$BACKEND_CONTAINER'
COMPOSE_NETWORK='$COMPOSE_NETWORK'

if docker inspect "\$BACKEND_CONTAINER" >/dev/null 2>&1; then
  if docker network inspect "\$COMPOSE_NETWORK" >/dev/null 2>&1; then
    if ! docker inspect "\$BACKEND_CONTAINER" --format '{{json .NetworkSettings.Networks}}' | grep -q "\"\$COMPOSE_NETWORK\""; then
      docker network connect "\$COMPOSE_NETWORK" "\$BACKEND_CONTAINER"
    fi
  fi
fi

sleep 2
docker compose -f "\$REMOTE_DIR/docker-compose.yml" ps
docker logs --tail 30 "\$WEB_CONTAINER" 2>&1 | sed -n '1,120p'
EOF

echo "Deploy finished."

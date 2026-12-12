#!/usr/bin/env bash
set -euo pipefail

CONTAINER_NAME="${1:-bharatmarket_nginx}"
SINCE="${2:-24h}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if [ -f "$CONTAINER_NAME" ]; then
  exec node "${SCRIPT_DIR}/media-baseline-metrics.mjs" --file="$CONTAINER_NAME"
fi

docker logs --since "$SINCE" "$CONTAINER_NAME" 2>&1 \
  | node "${SCRIPT_DIR}/media-baseline-metrics.mjs"

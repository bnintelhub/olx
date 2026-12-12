#!/usr/bin/env bash
set -euo pipefail

# Root-owned signal watcher for Nginx /etc/nginx/media updates.
# The Node.js API & admin portal MUST NEVER execute nginx commands directly.

STAGE_DIR="${MEDIA_NGINX_STAGE_DIR:-/etc/nginx/media-stage}"
LIVE_DIR="${MEDIA_NGINX_LIVE_DIR:-/etc/nginx/media}"
BACKUP_DIR="${MEDIA_NGINX_BACKUP_DIR:-/etc/nginx/media-backup}"
SIGNAL_FILE="${STAGE_DIR}/reload.signal"
POLL_SECONDS="${MEDIA_WATCHER_POLL_SECONDS:-2}"
NGINX_CONTAINER="${MEDIA_NGINX_CONTAINER:-bharatmarket_nginx}"

run_nginx_cmd() {
  local cmd="$1"
  if command -v nginx >/dev/null 2>&1 && [ -z "${MEDIA_FORCE_DOCKER_NGINX:-}" ]; then
    nginx ${cmd}
  else
    docker exec "${NGINX_CONTAINER}" nginx ${cmd}
  fi
}

process_signal() {
  mkdir -p "${LIVE_DIR}" "${BACKUP_DIR}"
  rm -rf "${BACKUP_DIR:?}/"*
  cp -f "${LIVE_DIR}"/*.conf "${BACKUP_DIR}/" 2>/dev/null || true
  cp -f "${LIVE_DIR}"/*.map "${BACKUP_DIR}/" 2>/dev/null || true

  for f in canary.conf team-ips.conf offloaded.map; do
    if [ -f "${STAGE_DIR}/${f}" ]; then
      cp -f "${STAGE_DIR}/${f}" "${LIVE_DIR}/${f}"
    fi
  done

  if run_nginx_cmd "-t"; then
    run_nginx_cmd "-s reload"
    rm -f "${SIGNAL_FILE}"
    echo "[nginx-media-watcher] Validated and reloaded Nginx gracefully at $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  else
    echo "[nginx-media-watcher] ERROR: nginx -t failed! Restoring previous configuration." >&2
    cp -f "${BACKUP_DIR}"/*.conf "${LIVE_DIR}/" 2>/dev/null || true
    cp -f "${BACKUP_DIR}"/*.map "${LIVE_DIR}/" 2>/dev/null || true
    rm -f "${SIGNAL_FILE}"
    return 1
  fi
}

if [ "${1:-}" = "--once" ]; then
  if [ -f "${SIGNAL_FILE}" ]; then
    process_signal
  fi
  exit 0
fi

echo "[nginx-media-watcher] Watching ${SIGNAL_FILE} every ${POLL_SECONDS}s..."
while true; do
  if [ -f "${SIGNAL_FILE}" ]; then
    process_signal || true
  fi
  sleep "${POLL_SECONDS}"
done

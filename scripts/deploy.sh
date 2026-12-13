#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
HOST="${DEPLOY_HOST:-nyx-vps}"
URL="${DEPLOY_URL:-https://send.mromanowski.eu}"
pnpm -r typecheck
pnpm -C apps/web build
rsync -a --delete apps/web/dist/ "$HOST:/opt/nyx-send/web/"
rsync -a --delete apps/api/src "$HOST:/opt/nyx-send/api/"
rsync -a apps/api/package.json "$HOST:/opt/nyx-send/api/package.json"
ssh "$HOST" 'cd /opt/nyx-send/api && PATH=/opt/node24/bin:$PATH npm install --omit=dev --ignore-scripts --no-audit --no-fund --loglevel=error && chown -R root:root /opt/nyx-send && systemctl restart nyx-send && sleep 2 && systemctl is-active nyx-send'
curl -fsS -o /dev/null -w "%{http_code}\n" "$URL/"

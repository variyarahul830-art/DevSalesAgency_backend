#!/usr/bin/env bash
# Run on the backend VM:  ~/DevSalesAgency_backend/deploy/server-deploy.sh
# Pulls main, builds, swaps /opt/project-backend, health-checks, and rolls back on failure.
set -euo pipefail

APP=/opt/project-backend
SVC=project-backend
HEALTH_URL=http://127.0.0.1:4000/api/auth/me
HEALTH_CODE=401

cd "$(dirname "$0")/.."
git pull --ff-only origin main
npm ci --no-audit --no-fund

stamp=$(mktemp)
# The Next.js security advisory makes the build exit nonzero even when output is produced.
NODE_OPTIONS=--max-old-space-size=768 NEXT_TELEMETRY_DISABLED=1 npx next build --webpack || true
if [ ! .next/standalone/server.js -nt "$stamp" ]; then rm -f "$stamp"; echo "Build did not produce a new release; nothing deployed." >&2; exit 1; fi
rm -f "$stamp"

NEW=$APP.new
sudo rm -rf "$NEW"
sudo install -d -o ubuntu -g ubuntu "$NEW"
cp -a .next/standalone/. "$NEW/"
mkdir -p "$NEW/.next/static" && cp -a .next/static/. "$NEW/.next/static/"
[ -d public ] && cp -a public "$NEW/public"
[ -d assets ] && cp -a assets "$NEW/assets"
cp -p "$APP/.env" "$NEW/.env"

sudo systemctl stop "$SVC"
sudo rm -rf "$APP.prev"
sudo mv "$APP" "$APP.prev"
sudo mv "$NEW" "$APP"
sudo systemctl start "$SVC"

for _ in $(seq 1 40); do
  code=$(curl -s -o /dev/null -w '%{http_code}' "$HEALTH_URL" || true)
  if [ "$code" = "$HEALTH_CODE" ]; then
    sudo rm -rf "$APP.prev"
    echo "Deployed $(git rev-parse --short HEAD) - $SVC is healthy."
    exit 0
  fi
  sleep 1
done

echo "Health check failed; rolling back." >&2
sudo systemctl stop "$SVC"
sudo rm -rf "$APP.failed"
sudo mv "$APP" "$APP.failed"
sudo mv "$APP.prev" "$APP"
sudo systemctl start "$SVC"
exit 1

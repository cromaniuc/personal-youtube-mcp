#!/usr/bin/env bash
# Deploys from CI without printing personal values: logs of a public repository are public.
set -uo pipefail
log=$(mktemp); out=$(mktemp)
WRANGLER_OUTPUT_FILE_PATH="$out" npx --no-install wrangler deploy >"$log" 2>&1
status=$?
sed -E 's#https://[A-Za-z0-9.-]+\.workers\.dev#https://<worker>#g; s/[0-9a-f]{32}/<id>/g; s/UC[A-Za-z0-9_-]{22}/<channel>/g; s/^(env\.[A-Z_]+) \([^)]*\)/\1/; s/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+/<email>/g' "$log"
[ "$status" -eq 0 ] || exit "$status"
url=$(grep -oE 'https://[A-Za-z0-9.-]+\.workers\.dev' "$out" | head -1)
[ -n "$url" ] || { echo "The deployment did not report a workers.dev URL."; exit 1; }
if [ -n "${GITHUB_ENV:-}" ]; then echo "::add-mask::$url"; echo "MCP_BASE_URL=$url" >>"$GITHUB_ENV"; fi

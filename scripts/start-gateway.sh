#!/usr/bin/env bash
# Start the Noticer gateway (causal-engine-gateway) locally for one GitHub Actions run,
# issue a one-run API key, and export NOTICER_GATEWAY_URL / NOTICER_API_KEY to later steps.
# Usage: scripts/start-gateway.sh <path-to-gateway-source>
set -euo pipefail

GATEWAY_DIR="$(cd "${1:?gateway source dir required}" && pwd)"
PORT="${GATEWAY_PORT:-8787}"
DATA_DIR="$(mktemp -d)"
INVITE="$(openssl rand -hex 24)"
echo "::add-mask::${INVITE}"

python -m pip install --quiet -r "${GATEWAY_DIR}/requirements.txt"

# Fresh, throwaway state for this run only. Top-ups stay off; the one-run key's
# welcome credits (20) cover a full run of either worker.
export LEDGER_PATH="${DATA_DIR}/ledger.json" ACCOUNTS_PATH="${DATA_DIR}/accounts.json" \
  RECEIPTS_PATH="${DATA_DIR}/receipts.json" RECEIPT_KEYS_PATH="${DATA_DIR}/receipt_keys.json" \
  TRANSPARENCY_LOG_PATH="${DATA_DIR}/transparency.json" TELEMETRY_STREAM_PATH="${DATA_DIR}/telemetry.jsonl" \
  CONTROLLED_BETA_INVITE="${INVITE}" ENABLE_DEV_TOPUP=false \
  PUBLIC_BASE_URL="${PUBLIC_RECEIPT_BASE_URL:-http://127.0.0.1:${PORT}}"
# Optional: a stable Ed25519 key (GitHub secret) makes receipts DSSE-signed instead of UNSIGNED.
if [ -n "${CAUSAL_RECEIPT_SIGNING_KEY:-}" ]; then export CAUSAL_RECEIPT_SIGNING_KEY; fi

(cd "${GATEWAY_DIR}" && setsid nohup python -m uvicorn main:app --host 127.0.0.1 --port "${PORT}" --log-level warning < /dev/null > "${DATA_DIR}/gateway.log" 2>&1 &)

for _ in $(seq 1 60); do
  if curl -sf "http://127.0.0.1:${PORT}/health" > /dev/null; then break; fi
  sleep 1
done
# Logs stay on the runner; they are never printed, so gateway internals do not appear in public Actions logs.
curl -sf "http://127.0.0.1:${PORT}/health" > /dev/null || { echo "Gateway did not start within 60 seconds."; exit 1; }

KEY="$(curl -sf -X POST "http://127.0.0.1:${PORT}/v1/accounts/register" \
  -H "X-Beta-Invite: ${INVITE}" -H "content-type: application/json" \
  -d '{"channel":"mcp","install_fingerprint":"noticer-live-github-actions"}' \
  | python -c 'import json,sys; print(json.load(sys.stdin)["api_key"])')"
echo "::add-mask::${KEY}"

{
  echo "NOTICER_GATEWAY_URL=http://127.0.0.1:${PORT}"
  echo "NOTICER_API_KEY=${KEY}"
} >> "${GITHUB_ENV:-/dev/null}"

# Optional extra one-run keys for jobs that make more checks than one key's allowance covers.
EXTRA=""
for i in $(seq 1 "${GATEWAY_EXTRA_KEYS:-0}"); do
  K="$(curl -sf -X POST "http://127.0.0.1:${PORT}/v1/accounts/register" \
    -H "X-Beta-Invite: ${INVITE}" -H "content-type: application/json" \
    -d "{\"channel\":\"mcp\",\"install_fingerprint\":\"noticer-live-github-actions-${i}\"}" \
    | python -c 'import json,sys; print(json.load(sys.stdin)["api_key"])' || true)"
  if [ -n "${K}" ]; then echo "::add-mask::${K}"; EXTRA="${EXTRA:+${EXTRA},}${K}"; fi
done
if [ -n "${EXTRA}" ]; then echo "NOTICER_API_KEYS_EXTRA=${EXTRA}" >> "${GITHUB_ENV:-/dev/null}"; fi
echo "Gateway is up on port ${PORT} with a one-run key."

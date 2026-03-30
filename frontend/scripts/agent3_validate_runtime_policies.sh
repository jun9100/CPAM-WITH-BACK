#!/usr/bin/env bash
set -euo pipefail

# Agent3 runtime verification script for CPAMC API user policy/statistics.
# Supports both remote (ssh) and local config modes.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$REPO_DIR"

MODE="${MODE:-remote}"                # remote | local
TARGET_NAME="${TARGET_NAME:-$MODE}"
BASE_URL="${BASE_URL:-}"
MGMT_KEY="${MGMT_KEY:-}"
API_KEY="${API_KEY:-}"
MODEL="${MODEL:-gpt-5.3-codex}"

# remote mode
SSH_HOST="${SSH_HOST:-gcphk}"
REMOTE_CONFIG_PATH="${REMOTE_CONFIG_PATH:-/home/gcp/cpam-gcphk/config.yaml}"
REMOTE_RUNTIME_STORE_PATH="${REMOTE_RUNTIME_STORE_PATH:-/home/gcp/cpam-gcphk/runtime/api-user-usage.json}"

# local mode
LOCAL_CONFIG_PATH="${LOCAL_CONFIG_PATH:-/Volumes/Data/vscode/CPAM/.tmp-gcphk-localtest/config.yaml}"
LOCAL_RUNTIME_STORE_PATH="${LOCAL_RUNTIME_STORE_PATH:-/Volumes/Data/vscode/CPAM/.tmp-gcphk-localtest/runtime/api-user-usage.json}"

NOW_UTC="$(date -u +%Y%m%dT%H%M%SZ)"
RESULT_DIR="${RESULT_DIR:-$REPO_DIR/docs/agent3-results/${NOW_UTC}-${TARGET_NAME}}"
mkdir -p "$RESULT_DIR"

LOG_FILE="$RESULT_DIR/run.log"
RESULT_JSON="$RESULT_DIR/result.json"

CONFIG_WORK="$RESULT_DIR/config.work.yaml"
CONFIG_BACKUP_LOCAL="$RESULT_DIR/config.backup.yaml"
REMOTE_BACKUP_PATH=""

log() {
  echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] $*" | tee -a "$LOG_FILE"
}

fail() {
  log "ERROR: $*"
  exit 1
}

require_cmds() {
  local missing=0
  for cmd in curl jq node; do
    if ! command -v "$cmd" >/dev/null 2>&1; then
      echo "missing command: $cmd" >&2
      missing=1
    fi
  done
  if [ "$missing" -ne 0 ]; then
    fail "missing required commands"
  fi
}

json_escape() {
  jq -R -s '.' <<<"$1"
}

request_chat() {
  local model="$1"
  local outfile="$2"
  local code
  code="$(curl -sS -o "$outfile" -w '%{http_code}' \
    -H "Authorization: Bearer $API_KEY" \
    -H 'Content-Type: application/json' \
    "$BASE_URL/v1/chat/completions" \
    -d "{\"model\":\"${model}\",\"messages\":[{\"role\":\"user\",\"content\":\"agent3 policy test\"}],\"max_tokens\":16}")"
  echo "$code"
}

request_models() {
  local outfile="$1"
  local code
  code="$(curl -sS -o "$outfile" -w '%{http_code}' \
    -H "Authorization: Bearer $API_KEY" \
    "$BASE_URL/v1/models")"
  echo "$code"
}

fetch_usage() {
  local outfile="$1"
  local code
  code="$(curl -sS -o "$outfile" -w '%{http_code}' \
    -H "Authorization: Bearer $MGMT_KEY" \
    "$BASE_URL/v0/management/usage")"
  if [ "$code" != "200" ]; then
    fail "fetch /usage failed with HTTP $code"
  fi
}

usage_snapshot_json() {
  local usage_file="$1"
  jq -c --arg key "$API_KEY" '
    def details:
      (((.usage // .).apis // {})[$key].models // {}
        | to_entries
        | map(.value.details // [])
        | add // []);
    def token_of($d):
      ($d.tokens.total_tokens //
       (($d.tokens.input_tokens // 0)
       +($d.tokens.output_tokens // 0)
       +($d.tokens.reasoning_tokens // 0)
       +($d.tokens.cached_tokens // ($d.tokens.cache_tokens // 0))));
    {
      requests: (details | length),
      tokens: (details | map(token_of(.)) | add // 0),
      failures: (details | map(select(.failed == true)) | length),
      last_used: (details | map(.timestamp) | sort | last // ""),
      has_key: ((((.usage // .).apis // {}) | has($key)) // false)
    }' "$usage_file"
}

runtime_event_count() {
  if [ "$MODE" = "remote" ]; then
    ssh "$SSH_HOST" "bash -s" <<EOF_REMOTE
set -e
f='$REMOTE_RUNTIME_STORE_PATH'
if [ ! -f "\$f" ]; then
  echo 0
  exit 0
fi
jq -r --arg key '$API_KEY' '.events[\$key] | length // 0' "\$f"
EOF_REMOTE
  else
    if [ ! -f "$LOCAL_RUNTIME_STORE_PATH" ]; then
      echo 0
      return
    fi
    jq -r --arg key "$API_KEY" '.events[$key] | length // 0' "$LOCAL_RUNTIME_STORE_PATH"
  fi
}

prepare_config() {
  if [ "$MODE" = "remote" ]; then
    REMOTE_BACKUP_PATH="${REMOTE_CONFIG_PATH}.bak.agent3.${NOW_UTC}"
    log "remote backup: $REMOTE_BACKUP_PATH"
    ssh "$SSH_HOST" "cp '$REMOTE_CONFIG_PATH' '$REMOTE_BACKUP_PATH'"
    scp -q "$SSH_HOST:$REMOTE_CONFIG_PATH" "$CONFIG_WORK"
  else
    cp "$LOCAL_CONFIG_PATH" "$CONFIG_BACKUP_LOCAL"
    cp "$LOCAL_CONFIG_PATH" "$CONFIG_WORK"
  fi
}

restore_config() {
  set +e
  if [ "$MODE" = "remote" ]; then
    if [ -n "$REMOTE_BACKUP_PATH" ]; then
      log "restoring remote config from $REMOTE_BACKUP_PATH"
      ssh "$SSH_HOST" "cp '$REMOTE_BACKUP_PATH' '$REMOTE_CONFIG_PATH'"
      sleep 4
    fi
  else
    if [ -f "$CONFIG_BACKUP_LOCAL" ]; then
      log "restoring local config from backup"
      cp "$CONFIG_BACKUP_LOCAL" "$LOCAL_CONFIG_PATH"
      sleep 4
    fi
  fi
}

apply_config() {
  if [ "$MODE" = "remote" ]; then
    scp -q "$CONFIG_WORK" "$SSH_HOST:$REMOTE_CONFIG_PATH"
  else
    cp "$CONFIG_WORK" "$LOCAL_CONFIG_PATH"
  fi
  sleep 4
}

patch_policy() {
  local policy_json="$1"
  POLICY_JSON="$policy_json" TARGET_API_KEY="$API_KEY" TARGET_MODEL="$MODEL" node <<'EOF_NODE'
const fs = require('fs');
const { parseDocument } = require('yaml');

const file = process.env.CONFIG_WORK_FILE;
const apiKey = process.env.TARGET_API_KEY;
const model = process.env.TARGET_MODEL;
const policy = JSON.parse(process.env.POLICY_JSON || '{}');

const text = fs.readFileSync(file, 'utf8');
const doc = parseDocument(text);
if (doc.errors && doc.errors.length) {
  throw new Error(`yaml parse failed: ${doc.errors[0].message}`);
}
const root = doc.toJS() || {};
if (!root['api-user-management'] || !Array.isArray(root['api-user-management'].users)) {
  throw new Error('api-user-management.users not found');
}
const users = root['api-user-management'].users;
const idx = users.findIndex((u) => String(u?.['api-key'] || '').trim() === apiKey);
if (idx < 0) {
  throw new Error(`api user not found for key: ${apiKey}`);
}
const user = { ...users[idx] };
user.enabled = policy.enabled;
user['expires-at'] = policy.expiresAt;
user['quota-metric'] = policy.quotaMetric;
user['quota-limit'] = Number(policy.quotaLimit);
user['limit-5h'] = Number(policy.limit5h);
user['limit-weekly'] = Number(policy.limitWeekly);
user['limit-total'] = Number(policy.limitTotal);
user['available-models'] = [model];
users[idx] = user;

root['api-user-management'] = {
  ...root['api-user-management'],
  version: 2,
  'updated-at': new Date().toISOString(),
  users,
};

doc.contents = root;
fs.writeFileSync(file, doc.toString({ indent: 2, lineWidth: 120, minContentWidth: 0 }), 'utf8');
EOF_NODE
}

run_case_quota() {
  local case_name="$1"
  local target_limit="$2" # limit5h|limitWeekly|limitTotal|quotaLimit

  local base_count
  base_count="$(runtime_event_count)"
  base_count="${base_count:-0}"

  local limit=$((base_count + 1))
  local high=$((base_count + 1000))

  local limit5h=0 limitWeekly=0 limitTotal=0 quotaLimit="$high"
  case "$target_limit" in
    limit5h) limit5h="$limit" ;;
    limitWeekly) limitWeekly="$limit" ;;
    limitTotal) limitTotal="$limit" ;;
    quotaLimit) quotaLimit="$limit" ;;
    *) fail "unknown target_limit: $target_limit" ;;
  esac

  local policy
  policy="$(jq -nc \
    --argjson enabled true \
    --arg expiresAt '2030-01-01T00:00:00.000Z' \
    --arg quotaMetric 'requests' \
    --argjson quotaLimit "$quotaLimit" \
    --argjson limit5h "$limit5h" \
    --argjson limitWeekly "$limitWeekly" \
    --argjson limitTotal "$limitTotal" \
    '{enabled:$enabled,expiresAt:$expiresAt,quotaMetric:$quotaMetric,quotaLimit:$quotaLimit,limit5h:$limit5h,limitWeekly:$limitWeekly,limitTotal:$limitTotal}')"

  patch_policy "$policy"
  apply_config

  local body1="$RESULT_DIR/${case_name}.req1.json"
  local body2="$RESULT_DIR/${case_name}.req2.json"
  local code1 code2 limit_key2 error2

  code1="$(request_chat "$MODEL" "$body1")"
  code2="$(request_chat "$MODEL" "$body2")"
  limit_key2="$(jq -r '.limit_key // empty' "$body2" 2>/dev/null || true)"
  error2="$(jq -r '.error.message // .error // .message // empty' "$body2" 2>/dev/null || true)"

  jq -nc \
    --arg case "$case_name" \
    --arg type "quota" \
    --arg target "$target_limit" \
    --arg code1 "$code1" \
    --arg code2 "$code2" \
    --arg limit_key2 "$limit_key2" \
    --arg error2 "$error2" \
    --argjson base_count "$base_count" \
    --argjson expect_limit "$limit" \
    '{case:$case,type:$type,target:$target,base_count:$base_count,expect_limit:$expect_limit,code1:$code1,code2:$code2,limit_key2:$limit_key2,error2:$error2}'
}

run_case_enabled() {
  local policy
  policy="$(jq -nc \
    --argjson enabled false \
    --arg expiresAt '2030-01-01T00:00:00.000Z' \
    --arg quotaMetric 'requests' \
    --argjson quotaLimit 1000000 \
    --argjson limit5h 0 \
    --argjson limitWeekly 0 \
    --argjson limitTotal 0 \
    '{enabled:$enabled,expiresAt:$expiresAt,quotaMetric:$quotaMetric,quotaLimit:$quotaLimit,limit5h:$limit5h,limitWeekly:$limitWeekly,limitTotal:$limitTotal}')"
  patch_policy "$policy"
  apply_config

  local body="$RESULT_DIR/enabled_false.req.json"
  local code err
  code="$(request_chat "$MODEL" "$body")"
  err="$(jq -r '.error // .error.message // .message // empty' "$body" 2>/dev/null || true)"

  jq -nc --arg case 'enabled_false' --arg type 'enabled' --arg code "$code" --arg error "$err" \
    '{case:$case,type:$type,code:$code,error:$error}'
}

run_case_expired() {
  local policy
  policy="$(jq -nc \
    --argjson enabled true \
    --arg expiresAt '2000-01-01T00:00:00.000Z' \
    --arg quotaMetric 'requests' \
    --argjson quotaLimit 1000000 \
    --argjson limit5h 0 \
    --argjson limitWeekly 0 \
    --argjson limitTotal 0 \
    '{enabled:$enabled,expiresAt:$expiresAt,quotaMetric:$quotaMetric,quotaLimit:$quotaLimit,limit5h:$limit5h,limitWeekly:$limitWeekly,limitTotal:$limitTotal}')"
  patch_policy "$policy"
  apply_config

  local body="$RESULT_DIR/expired.req.json"
  local code err
  code="$(request_chat "$MODEL" "$body")"
  err="$(jq -r '.error // .error.message // .message // empty' "$body" 2>/dev/null || true)"

  jq -nc --arg case 'expires_at_past' --arg type 'expires' --arg code "$code" --arg error "$err" \
    '{case:$case,type:$type,code:$code,error:$error}'
}

run_case_stats() {
  local policy
  policy="$(jq -nc \
    --argjson enabled true \
    --arg expiresAt '2030-01-01T00:00:00.000Z' \
    --arg quotaMetric 'requests' \
    --argjson quotaLimit 1000000 \
    --argjson limit5h 0 \
    --argjson limitWeekly 0 \
    --argjson limitTotal 0 \
    '{enabled:$enabled,expiresAt:$expiresAt,quotaMetric:$quotaMetric,quotaLimit:$quotaLimit,limit5h:$limit5h,limitWeekly:$limitWeekly,limitTotal:$limitTotal}')"
  patch_policy "$policy"
  apply_config

  local usage_before="$RESULT_DIR/stats.usage.before.json"
  local usage_after="$RESULT_DIR/stats.usage.after.json"
  fetch_usage "$usage_before"
  local snap_before
  snap_before="$(usage_snapshot_json "$usage_before")"

  local ok_body="$RESULT_DIR/stats.success.req.json"
  local fail_body="$RESULT_DIR/stats.failure.req.json"
  local ok_code fail_code
  ok_code="$(request_chat "$MODEL" "$ok_body")"
  fail_code="$(request_chat "agent3-nonexistent-model" "$fail_body")"
  sleep 2

  fetch_usage "$usage_after"
  local snap_after
  snap_after="$(usage_snapshot_json "$usage_after")"

  jq -nc \
    --arg case 'usage_stats' \
    --arg type 'stats' \
    --arg ok_code "$ok_code" \
    --arg fail_code "$fail_code" \
    --argjson before "$snap_before" \
    --argjson after "$snap_after" '
      {
        case:$case,
        type:$type,
        ok_code:$ok_code,
        fail_code:$fail_code,
        before:$before,
        after:$after,
        delta:{
          requests: ($after.requests - $before.requests),
          tokens: ($after.tokens - $before.tokens),
          failures: ($after.failures - $before.failures),
          last_used_changed: ($after.last_used != $before.last_used)
        }
      }'
}

main() {
  require_cmds
  [ -n "$BASE_URL" ] || fail "BASE_URL is required"
  [ -n "$MGMT_KEY" ] || fail "MGMT_KEY is required"
  [ -n "$API_KEY" ] || fail "API_KEY is required"

  CONFIG_WORK_FILE="$CONFIG_WORK"
  export CONFIG_WORK_FILE

  trap restore_config EXIT

  log "mode=$MODE target=$TARGET_NAME base=$BASE_URL model=$MODEL"
  prepare_config

  local models_body="$RESULT_DIR/models.json"
  local models_code
  models_code="$(request_models "$models_body")"
  local models_count
  models_count="$(jq -r '(.data // [] | length)' "$models_body" 2>/dev/null || echo 0)"
  log "models_code=$models_code models_count=$models_count"

  local usage_init="$RESULT_DIR/usage.init.json"
  fetch_usage "$usage_init"
  local init_snap
  init_snap="$(usage_snapshot_json "$usage_init")"
  log "init_usage=$(echo "$init_snap" | jq -c '.')"

  {
    jq -nc --arg phase 'init' --arg models_code "$models_code" --argjson models_count "$models_count" --argjson usage "$init_snap" \
      '{phase:$phase,models_code:$models_code,models_count:$models_count,usage:$usage}'

    run_case_stats
    run_case_quota 'quota_limit_5h' 'limit5h'
    run_case_quota 'quota_limit_weekly' 'limitWeekly'
    run_case_quota 'quota_limit_total' 'limitTotal'
    run_case_quota 'quota_quota_limit' 'quotaLimit'
    run_case_enabled
    run_case_expired
  } | jq -s '.' > "$RESULT_JSON"

  log "result_json=$RESULT_JSON"
  jq '.' "$RESULT_JSON" | tee -a "$LOG_FILE" >/dev/null

  log "done"
}

main "$@"

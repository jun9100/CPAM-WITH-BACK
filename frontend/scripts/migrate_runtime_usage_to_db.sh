#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'EOF'
Usage:
  migrate_runtime_usage_to_db.sh --runtime-file <path> --db-container <name> [options]

Options:
  --runtime-file <path>   Path to api-user-usage.json
  --db-container <name>   Postgres container name used with `docker exec`
  --db-name <name>        Database name (default: cpamc)
  --db-user <name>        Database user (default: cpamc)
  --batch-size <n>        Rows per INSERT batch (default: 500)
  --apply                 Execute migration (default: dry-run only)
  --help                  Show this help

Notes:
  - The script is idempotent for the same event payload. Existing rows are skipped.
  - Duplicate detection key: api_key + event_at + requests + tokens + failed
  - status_code/model participate in duplicate detection only when present in the runtime payload
EOF
}

RUNTIME_FILE=""
DB_CONTAINER=""
DB_NAME="cpamc"
DB_USER="cpamc"
BATCH_SIZE=500
APPLY=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --runtime-file)
      RUNTIME_FILE="${2:-}"
      shift 2
      ;;
    --db-container)
      DB_CONTAINER="${2:-}"
      shift 2
      ;;
    --db-name)
      DB_NAME="${2:-}"
      shift 2
      ;;
    --db-user)
      DB_USER="${2:-}"
      shift 2
      ;;
    --batch-size)
      BATCH_SIZE="${2:-}"
      shift 2
      ;;
    --apply)
      APPLY=1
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

require_cmd jq
require_cmd docker
require_cmd python3

[[ -n "$RUNTIME_FILE" ]] || {
  echo "--runtime-file is required" >&2
  exit 1
}
[[ -n "$DB_CONTAINER" ]] || {
  echo "--db-container is required" >&2
  exit 1
}
[[ -f "$RUNTIME_FILE" ]] || {
  echo "runtime file not found: $RUNTIME_FILE" >&2
  exit 1
}
[[ "$BATCH_SIZE" =~ ^[0-9]+$ ]] || {
  echo "--batch-size must be an integer" >&2
  exit 1
}
(( BATCH_SIZE > 0 )) || {
  echo "--batch-size must be > 0" >&2
  exit 1
}

docker exec "$DB_CONTAINER" true >/dev/null 2>&1 || {
  echo "unable to access docker container: $DB_CONTAINER" >&2
  exit 1
}

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

FLAT_JSON="$TMP_DIR/flat-events.json"

jq -c '
  [
    (.events // {}) | to_entries[]? as $entry
    | ($entry.value // [])[]?
    | (.ts // .timestampMs // 0 | tonumber) as $raw_ts
    | {
        api_key: $entry.key,
        event_at: (
          if $raw_ts >= 1000000000000 then
            (($raw_ts / 1000 | floor) | gmtime | strftime("%Y-%m-%dT%H:%M:%S"))
            + "."
            + (("000" + (($raw_ts % 1000) | floor | tostring))[-3:])
            + "Z"
          else
            ($raw_ts | floor | todateiso8601)
          end
        ),
        requests: ((.req // .requests // 1) | tonumber),
        tokens: ((.tok // .tokens // 0) | tonumber),
        failed: (.fail // .failed // false),
        status_code: (.statusCode // .status_code // null),
        model: (.model // null)
      }
    | select(.api_key != null and .api_key != "")
    | select(.event_at != "1970-01-01T00:00:00Z")
  ]
' "$RUNTIME_FILE" > "$FLAT_JSON"

TOTAL_EVENTS="$(jq 'length' "$FLAT_JSON")"
TOTAL_KEYS="$(jq '[.[].api_key] | unique | length' "$FLAT_JSON")"

echo "Runtime file: $RUNTIME_FILE"
echo "DB container: $DB_CONTAINER"
echo "Parsed events: $TOTAL_EVENTS"
echo "Distinct API keys: $TOTAL_KEYS"

if [[ "$TOTAL_EVENTS" -eq 0 ]]; then
  echo "No runtime events found. Nothing to migrate."
  exit 0
fi

echo "Top API keys in runtime file:"
jq -r '
  group_by(.api_key)
  | map({api_key: .[0].api_key, events: length, tokens: (map(.tokens) | add // 0)})
  | sort_by(-.events, -.tokens)
  | .[:10][]
  | "- \(.api_key): \(.events) events, \(.tokens) tokens"
' "$FLAT_JSON"

if [[ "$APPLY" -ne 1 ]]; then
  echo
  echo "Dry-run only. Re-run with --apply to insert missing rows into PostgreSQL."
  exit 0
fi

export DB_CONTAINER DB_USER DB_NAME FLAT_JSON BATCH_SIZE

python3 <<'PY'
import json
import math
import os
import subprocess
import sys

db_container = os.environ["DB_CONTAINER"]
db_user = os.environ["DB_USER"]
db_name = os.environ["DB_NAME"]
flat_json_path = os.environ["FLAT_JSON"]
batch_size = int(os.environ["BATCH_SIZE"])

with open(flat_json_path, "r", encoding="utf-8") as fh:
    rows = json.load(fh)

total = len(rows)
inserted = 0
for idx in range(0, total, batch_size):
    batch = rows[idx : idx + batch_size]
    payload = json.dumps(batch, ensure_ascii=False, separators=(",", ":"))
    sql = f"""
WITH src AS (
  SELECT *
  FROM json_to_recordset($json${payload}$json$) AS x(
    api_key text,
    event_at timestamptz,
    requests integer,
    tokens bigint,
    failed boolean,
    status_code integer,
    model text
  )
),
ins AS (
  INSERT INTO cpam_api_user_usage_events (
    api_key, event_at, requests, tokens, failed, status_code, model
  )
  SELECT
    s.api_key,
    s.event_at,
    COALESCE(s.requests, 1),
    COALESCE(s.tokens, 0),
    COALESCE(s.failed, false),
    s.status_code,
    s.model
  FROM src s
  WHERE NOT EXISTS (
    SELECT 1
    FROM cpam_api_user_usage_events t
    WHERE t.api_key = s.api_key
      AND t.event_at = s.event_at
      AND t.requests = COALESCE(s.requests, 1)
      AND t.tokens = COALESCE(s.tokens, 0)
      AND t.failed = COALESCE(s.failed, false)
      AND (s.status_code IS NULL OR t.status_code = s.status_code)
      AND (s.model IS NULL OR t.model = s.model)
  )
  RETURNING 1
)
SELECT COUNT(*) FROM ins;
""".strip()

    cmd = [
        "docker",
        "exec",
        "-i",
        db_container,
        "psql",
        "-U",
        db_user,
        "-d",
        db_name,
        "-At",
        "-c",
        sql,
    ]
    result = subprocess.run(cmd, check=True, capture_output=True, text=True)
    batch_inserted = int((result.stdout or "0").strip() or "0")
    inserted += batch_inserted
    print(
        f"batch {idx // batch_size + 1}/{math.ceil(total / batch_size)}: "
        f"rows={len(batch)} inserted={batch_inserted}",
        flush=True,
    )

print(f"done: total_rows={total} inserted={inserted} skipped={total - inserted}")
PY

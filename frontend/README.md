# CLI Proxy API Management Center

A single-file Web UI (React + TypeScript) for operating and troubleshooting the **CLI Proxy API** via its **Management API** (config, credentials, logs, and usage).

[中文文档](README_CN.md)

**Main Project**: https://github.com/router-for-me/CLIProxyAPI  
**Example URL**: https://remote.router-for.me/  
**Minimum Required Version**: ≥ 6.8.0 (recommended ≥ 6.8.15)

Since version 6.0.19, the Web UI ships with the main program; access it via `/management.html` on the API port once the service is running.

## What this is (and isn’t)

- This repository is the Web UI only. It talks to the CLI Proxy API **Management API** (`/v0/management`) to read/update config, upload credentials, view logs, and inspect usage.
- It is **not** a proxy and does not forward traffic.

## Quick start

### Option A: Use the Web UI bundled in CLI Proxy API (recommended)

1. Start your CLI Proxy API service.
2. Open: `http://<host>:<api_port>/management.html`
3. Enter your **management key** and connect.

The address is auto-detected from the current page URL; manual override is supported.

### Option B: Run the dev server

```bash
npm install
npm run dev
```

Open `http://localhost:5173`, then connect to your CLI Proxy API backend instance.

### Option C: Build a single HTML file

```bash
npm install
npm run build
```

- Output: `dist/index.html` (all assets are inlined).
- For CLI Proxy API bundling, the release workflow renames it to `management.html`.
- To preview locally: `npm run preview`

Tip: opening `dist/index.html` via `file://` may be blocked by browser CORS; serving it (preview/static server) is more reliable.

### Option D: Run UI with Docker (optional)

```bash
# Optional: point to your CLI Proxy API backend (without /v0/management)
export BACKEND_BASE_URL=http://host.docker.internal:8317

docker compose up -d --build
```

- Default UI URL: `http://127.0.0.1:18080`
- If `BACKEND_BASE_URL` is not set, management API proxy is disabled; use the real backend address in the login form.

### Option E: Safe deploy to gcphk (preserve remote `.env`)

Use the repository script instead of running `rsync --delete` against the remote project root.

```bash
npm run deploy:gcphk
```

Or explicitly:

```bash
bash scripts/deploy_gcphk_preserve_env.sh \
  --host gcphk \
  --remote-dir /home/gcp/cpam-gcphk-clean
```

The script syncs only deploy-safe files:

1. `dist/`
2. `Dockerfile`
3. `docker-compose.yml`
4. `docker/server.mjs`

It preserves remote runtime/config files:

1. `.env`
2. `config.yaml`
3. `auths/`
4. `logs/`
5. `runtime/`

It also:

1. Rebuilds `cpamc-web` only
2. Reattaches the existing `cli-proxy-api` container to the current Compose default network

This avoids repeat incidents where the remote `.env` is deleted, `API_USER_MANAGEMENT_KEY` disappears, or `cpma-codex -> cli-proxy-api` starts returning `502`.

## Connecting to the server

### API address

You can enter any of the following; the UI will normalize it:

- `localhost:8317`
- `http://192.168.1.10:8317`
- `https://example.com:8317`
- `http://example.com:8317/v0/management` (also accepted; the suffix is removed internally)

### Management key (not the same as API keys)

The management key is sent with every request as:

- `Authorization: Bearer <MANAGEMENT_KEY>` (default)

This is different from the proxy `api-keys` you manage inside the UI (those are for client requests to the proxy endpoints).

### Remote management

If you connect from a non-localhost browser, the server must allow remote management (e.g. `allow-remote-management: true`).  
See `api.md` for the full authentication rules, server-side limits, and edge cases.

## Connection Source Switching and Compatibility Notes

- After login, the top-right current-connection area can be used directly as the management backend source switcher.
- This is intended for backends that expose the full CLI Proxy API **Management API**, such as `cpam-codex` and `cpam-qwen`.
- Services such as `grok2api` only provide an OpenAI-compatible runtime API and do not expose the full `/v0/management/*` surface, so they should not be treated as full management-source targets.

### `HEAD /management.html` vs `GET /management.html`

- Some upstream CLI Proxy API deployments respond with `404` to `HEAD /management.html` while still returning `200` to `GET /management.html`.
- This usually means upstream `HEAD` handling is incomplete; it does not automatically indicate a broken management page or a broken reverse proxy.
- For reverse-proxy validation and health checks, prefer `GET /management.html` instead of relying on `HEAD /management.html` alone.

## What you can manage (mapped to the UI pages)

- **Dashboard**: connection status, server version/build date, quick counts, model availability snapshot.
- **Basic Settings**: debug, proxy URL, request retry, quota fallback (switch project or preview models when limits reached), usage statistics, request logging, file logging, WebSocket auth.
- **API Keys**: manage proxy `api-keys` (add/edit/delete).
- **API User Management**: a dedicated page to centrally manage purchased API users (name, remark, API key, created time, validity days, expiration time, enabled flag, quota metric, quota limit), plus per-user usage caps for `5h`, `weekly`, and `total` windows; includes auto-generated API key support and per-user allowed-model selection; import existing `api-keys`, and sync only enabled + non-expired users back to server-side `api-keys` on save. Newly created users now default to `tokens` quota with `quotaLimit`, `limit-5h`, `limit-weekly`, and `limit-total` all set to `0` (unlimited). Older builds mistakenly prefilled `300000 / 5000 / 50000 / 300000`; when the page detects exactly that legacy preset and you only change `quotaLimit`, it now clears those old window limits automatically so a raised quota does not stay blocked by the stale total cap. Only negative values or non-numeric values are considered invalid. In Docker proxy mode, `cpamc_web` enforces runtime policies from `api-user-management`: model allowlist filtering, disabled/expired key blocking, and `5h / 7d / total / quota-limit` quota limits.
- **AI Providers**:
  - Gemini/Codex/Claude/Vertex key entries (base URL, headers, proxy, model aliases, excluded models, prefix).
  - OpenAI-compatible providers (multiple API keys, custom headers, model alias import via `/v1/models`, optional browser-side "chat/completions" test).
  - Ampcode integration (upstream URL/key, force mappings, model mapping table).
- **Auth Files**: upload/download/delete JSON credentials, filter/search/pagination, runtime-only indicators, view supported models per credential (when the server supports it), manage OAuth excluded models (supports `*` wildcards), configure OAuth model alias mappings.
- **OAuth**: start OAuth/device flows for supported providers, poll status, optionally submit callback `redirect_url`; includes iFlow cookie import.
- **Telegram Module**: configure Telegram bot integration metadata and auto-command templates (`add account`, `query remaining time`, `query remaining usage`). The `add` command supports optional `models_csv` (`,` or `|` separated) and syncs allowed models onto the created API user; includes a built-in command runner for quick debugging.
- **Quota Management**: manage quota limits and usage for Claude, Antigravity, Codex, Gemini CLI, and other providers.
- **Usage**: requests/tokens charts (hour/day), per-API & per-model breakdown, cached/reasoning token breakdown, RPM/TPM window, optional cost estimation with locally-saved model pricing.
- **Per-user usage visibility**: in API User Management, monitor each user’s requests, tokens, failure rate, quota consumption progress, last-used timestamp, and remaining quota in `5h / weekly / total` windows.
- **Config**: edit `/config.yaml` in-browser with YAML highlighting + search, then save/reload.
- **Logs**: tail logs with incremental polling, auto-refresh, search, hide management traffic, clear logs; download request error log files.
- **System**: quick links + fetch `/v1/models` (grouped view). Requires at least one proxy API key to query models.

## Tech Stack

- React 19 + TypeScript 5.9
- Vite 7 (single-file build)
- Zustand (state management)
- Axios (HTTP client)
- react-router-dom v7 (HashRouter)
- Chart.js (data visualization)
- CodeMirror 6 (YAML editor)
- SCSS Modules (styling)
- i18next (internationalization)

## Internationalization

Currently supports three languages:

- English (en)
- Simplified Chinese (zh-CN)
- Russian (ru)

The UI language is automatically detected from browser settings and can be manually switched at the bottom of the page.

## Browser Compatibility

- Build target: `ES2020`
- Supports modern browsers (Chrome, Firefox, Safari, Edge)
- Responsive layout for mobile and tablet access

## Build & release notes

- Vite produces a **single HTML** output (`dist/index.html`) with all assets inlined (via `vite-plugin-singlefile`).
- Tagging `vX.Y.Z` triggers `.github/workflows/release.yml` to publish `dist/management.html`.
- The UI version shown in the footer is injected at build time (env `VERSION`, git tag, or `package.json` fallback).

## Security notes

- The management key is stored in browser `localStorage` using a lightweight obfuscation format (`enc::v1::...`) to avoid plaintext storage; treat it as sensitive.
- Use a dedicated browser profile/device for management. Be cautious when enabling remote management and evaluate its exposure surface.

## Troubleshooting

- **Can’t connect / 401**: confirm the API address and management key; remote access may require enabling remote management in the server config.
- **Repeated auth failures**: the server may temporarily block remote IPs.
- **Logs page missing**: enable “Logging to file” in Basic Settings; the navigation item is shown only when file logging is enabled.
- **Some features show “unsupported”**: the backend may be too old or the endpoint is disabled/absent (common for model lists per auth file, excluded models, logs).
- **OpenAI provider test fails**: the test runs in the browser and depends on network/CORS of the provider endpoint; a failure here does not always mean the server cannot reach it.
- **`/api/*` path returns HTML instead of JSON**: update to the latest `cpamc_web` image/build that includes legacy path compatibility (`/api/v0/management/*` and `/api/v1/*`), then rebuild the container.
- **API user limit fields keep falling back to defaults**: `quotaLimit`, `limit-5h`, `limit-weekly`, and `limit-total` now accept `0` as unlimited. This also applies to Telegram `/api_add`; passing `0` should stay `0` instead of reverting to the default policy.
- **API user runtime policy / usage verification**: see `docs/GCPHK_RUNTIME_TROUBLESHOOTING_CN.md` (gcphk troubleshooting + local container reproduction + monitoring checklist) and `docs/API_USER_RUNTIME_POLICY_CN.md` (quick validation commands).
- **Database rollout/migration**: see `docs/DB_MIGRATION_CN.md` (minimal PostgreSQL integration and cutover steps).
- **Operations / rollback**: see `docs/OPERATIONS_CN.md` (gcphk online drill, DB-first cutover, rollback, and validation commands).
- **Current production topology / rollback map**: see `docs/PRODUCTION_TOPOLOGY_AND_ROLLBACK_CN.md` (sg / gcphk / gcptw topology, current DB placement, verified traffic path, and rollback checklist).
- **Project overview**: see `docs/PROJECT_OVERVIEW_CN.md` (architecture, customizations, directory map, suggested reading order).

### gcphk custom deployment quick checks (`/api` compatibility)

For custom deployments such as `gcphk.fansoar.com:28082`, run these checks after every rebuild:

```bash
BASE_URL="http://gcphk.fansoar.com:28082"
MANAGEMENT_KEY="<MANAGEMENT_KEY>"
CLIENT_API_KEY="<CLIENT_API_KEY>"

# 1) UI container health endpoint (must be JSON, not index.html)
curl -sS -i "${BASE_URL}/api/health"

# 2) Management API legacy compatibility path
curl -sS -i \
  -H "Authorization: Bearer ${MANAGEMENT_KEY}" \
  "${BASE_URL}/api/v0/management/config"

# 3) Runtime API legacy compatibility path
curl -sS -i \
  -H "Authorization: Bearer ${CLIENT_API_KEY}" \
  "${BASE_URL}/api/v1/models"
```

Expected:

1. `/api/health` returns `200` with JSON body (`status: ok`).
2. `/api/v0/management/config` returns JSON (usually `200` with valid key, `401` with missing/invalid key).
3. `/api/v1/models` returns model list JSON (or auth-related status), not HTML.

### Reverse proxy notes

When placing CPAM behind 1Panel/OpenResty/Nginx:

- Make sure the upstream port matches the actual container mapping. On `gcphk`, the current service port is `28082`, not `18317`.
- Forward `Authorization` as-is, and keep `/v1/*` plus `/api/v1/*` on the same upstream path behavior.
- Avoid duplicate response headers such as `Content-Length` or `Content-Type`; some OpenResty/Nginx setups will reject them with `502 Bad Gateway`.
- Use these minimal checks after each proxy change:

```bash
curl -sS -i "http://gcphk.fansoar.com:28082/api/health"
curl -sS -i -H "Authorization: Bearer ${CLIENT_API_KEY}" \
  "http://gcphk.fansoar.com:28082/v1/models"
curl -sS -i -H "Authorization: Bearer ${CLIENT_API_KEY}" \
  "http://gcphk.fansoar.com:28082/api/v1/models"
```

## TIR Reverse Proxy and Firewall Hardening (Brief)

Current production posture:

1. The official external entry for `tir` is `https://tir.fansoar.com`
2. `gcphk` is the only public entry point and proxies to `gcptw` private IP `10.140.15.216:8788`
3. `gcptw:8788` is no longer treated as a public entry and direct external access should fail
4. Local host checks on `gcptw` still use `http://127.0.0.1:8788/health`

Minimal validation commands:

```bash
curl -ksS https://tir.fansoar.com/health
curl -kI https://tir.fansoar.com/settings/vps
ssh gcphk 'curl -sS http://10.140.15.216:8788/health'
curl --max-time 5 -i http://gcptw.fansoar.com:8788/health
```

Expected results:

1. `tir.fansoar.com/health` returns `200`
2. `/settings/vps` redirects unauthenticated users to `/login`
3. `gcphk -> gcptw` private access to `8788` returns `200`
4. Direct external access to `gcptw:8788` does not return `200`

See [docs/PRODUCTION_TOPOLOGY_AND_ROLLBACK_CN.md](docs/PRODUCTION_TOPOLOGY_AND_ROLLBACK_CN.md) for the full topology, persistence scripts, and rollback steps.

## Database Mode

- `docker-compose.yml` now includes `cpam-db` (PostgreSQL) and mounts init SQL from `docker/postgres/init/`.
- `cpamc-web` supports:
  - `DATABASE_URL` (for example `postgresql://cpamc:cpamc_dev_password@cpam-db:5432/cpamc`)
  - `API_USER_DB_ENABLED` (`true|false`)
  - `API_USER_DB_POLICY_SYNC` (`true|false`, sync `api-user-management` policy from config to DB)
  - `API_USER_USAGE_SOURCES` (`db,backend,runtime` priority order for quota checks; recommended for production so DB is primary and backend stays fallback)
- Tables:
  - `cpam_api_user_policies` (normalized runtime policy)
  - `cpam_api_user_usage_events` (request/token/failure events for 5h/7d/total calculation)
- The repository keeps the `runtime/` directory for local development, but ignores `runtime/*.json` snapshots by default so real usage data, test traces, and sensitive values are not committed accidentally.
- One-time historical import script:
  - `scripts/migrate_runtime_usage_to_db.sh`
  - Purpose: import legacy events from `runtime/api-user-usage.json` into PostgreSQL so `5h / 7d / total` quotas and usage reporting can be consolidated.
  - Behavior: dry-run by default, batch inserts, idempotent duplicate checks, preserves millisecond timestamps, and tolerates runtime events that do not contain `status_code/model`.
  - Example:

```bash
# dry-run first
./scripts/migrate_runtime_usage_to_db.sh \
  --runtime-file runtime/api-user-usage.json \
  --db-container cpam-db

# then apply
./scripts/migrate_runtime_usage_to_db.sh \
  --runtime-file runtime/api-user-usage.json \
  --db-container cpam-db \
  --apply
```

- gcphk online verification summary:
  - API-user model allowlist enforcement was verified.
  - `limit-5h` was verified with a real `429 quota_exceeded` response.
  - Expired API keys were verified with a real `403 api_key_expired` response.
  - Historical runtime events were imported once into PostgreSQL, and re-running the script now skips existing rows instead of creating duplicates.
  - Note: `/v0/management/usage` still reflects backend-native usage output, so it should not be treated as the sole source of truth after switching runtime enforcement to DB-first.

## Development

```bash
npm run dev        # Vite dev server
npm run build      # tsc + Vite build
npm run preview    # serve dist locally
npm run lint       # ESLint (fails on warnings)
npm run format     # Prettier
npm run type-check # tsc --noEmit
```

## Contributing

Issues and PRs are welcome. Please include:

- Reproduction steps (server version + UI version)
- Screenshots for UI changes
- Verification notes (`npm run lint`, `npm run type-check`)

## License

MIT

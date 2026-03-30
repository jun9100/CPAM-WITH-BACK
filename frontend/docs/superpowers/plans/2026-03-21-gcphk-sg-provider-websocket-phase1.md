# GCPHK To SG Provider WebSocket Phase 1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make `client -> gcphk -> sg` support `/v1/responses` WebSocket end-to-end while keeping `gcphk` as the only public entrypoint, policy enforcement point, and usage-accounting point.

**Architecture:** Add a narrow WebSocket upgrade path to `cpamc-web` on `gcphk` so the public runtime can accept `GET /v1/responses` with `Upgrade: websocket`, re-run API-user policy on each `response.create` / `response.append`, and relay the upstream stream to `sg` without changing existing HTTP proxy behavior. Treat the maintained backend worktree on `sg` as a separate release candidate: verify or finish the existing bootstrap-failover and auth-pinning fixes there first, then update `sg`, and only after that update `gcphk`.

**Tech Stack:** Node.js ESM, `node:test`, Docker, Docker Compose, Go 1.26, `go test`, existing `cpamc-web` runtime in `docker/server.mjs`, maintained `CLIProxyAPI` backend worktree at `/Users/ron/.config/superpowers/worktrees/CLIProxyAPI-fork/cpam-core-api-user-policy`.

---

## File Map

### CPAM Execution Worktree

Create a clean execution worktree first, then make all `CPAM` code changes there:

- Create: `/Users/ron/.config/superpowers/worktrees/CPAM-gcphk-sg-provider-phase1`
  - Clean worktree for implementation so the unrelated dirty files in `/Volumes/Data/vscode/CPAM` stay untouched.
- Create: `/Users/ron/.config/superpowers/worktrees/CPAM-gcphk-sg-provider-phase1/docker/responses-websocket-proxy.mjs`
  - Focused helper for exact-route upgrade detection, handshake policy checks, frame-level model resolution, upstream relay, and usage extraction.
- Create: `/Users/ron/.config/superpowers/worktrees/CPAM-gcphk-sg-provider-phase1/tests/responsesWebSocketProxy.test.mjs`
  - Pure tests for route matching, policy rejection, frame-level model checks, and usage event extraction.
- Create: `/Users/ron/.config/superpowers/worktrees/CPAM-gcphk-sg-provider-phase1/tests/responsesWebSocketServer.test.mjs`
  - Integration-style tests for `server.mjs` wiring so HTTP `/v1/responses` stays unchanged and only WebSocket upgrades use the new path.
- Modify: `/Users/ron/.config/superpowers/worktrees/CPAM-gcphk-sg-provider-phase1/docker/server.mjs`
  - Wire `server.on('upgrade', ...)`, reuse current API-user policy helpers, and keep the existing HTTP fetch proxy intact.
- Modify: `/Users/ron/.config/superpowers/worktrees/CPAM-gcphk-sg-provider-phase1/Dockerfile`
  - Copy the full `docker/` directory into the image and install the runtime WebSocket dependency needed by the proxy helper.
- Modify: `/Users/ron/.config/superpowers/worktrees/CPAM-gcphk-sg-provider-phase1/package.json`
  - Add the runtime/test dependency used for local WebSocket tests.
- Modify: `/Users/ron/.config/superpowers/worktrees/CPAM-gcphk-sg-provider-phase1/package-lock.json`
  - Lock the added dependency for local reproducibility.
- Modify: `/Users/ron/.config/superpowers/worktrees/CPAM-gcphk-sg-provider-phase1/scripts/deploy_gcphk_preserve_env.sh`
  - Sync the full `docker/` directory instead of only `docker/server.mjs`, so the new helper ships to `gcphk`.

Do not touch these unrelated user-edited files during implementation:

- `/Volumes/Data/vscode/CPAM/src/pages/LoginPage.tsx`
- `/Volumes/Data/vscode/CPAM/src/services/api/client.ts`
- `/Volumes/Data/vscode/CPAM/src/stores/useAuthStore.ts`
- `/Volumes/Data/vscode/CPAM/src/stores/useConfigStore.ts`

### Maintained Backend Worktree For `sg`

- Modify if needed: `/Users/ron/.config/superpowers/worktrees/CLIProxyAPI-fork/cpam-core-api-user-policy/internal/runtime/executor/codex_websockets_failover.go`
  - Retryable bootstrap classification for pre-first-payload upstream failures.
- Modify if needed: `/Users/ron/.config/superpowers/worktrees/CLIProxyAPI-fork/cpam-core-api-user-policy/internal/runtime/executor/codex_websockets_failover_test.go`
  - Targeted regression tests for `401/402/403/408/429/5xx` bootstrap handling.
- Modify if needed: `/Users/ron/.config/superpowers/worktrees/CLIProxyAPI-fork/cpam-core-api-user-policy/internal/runtime/executor/codex_websockets_executor.go`
  - Reuse the existing auth-manager retry path before first successful payload.
- Modify if needed: `/Users/ron/.config/superpowers/worktrees/CLIProxyAPI-fork/cpam-core-api-user-policy/internal/runtime/executor/codex_websockets_executor_test.go`
  - Confirm “no retry after first payload” stays true.
- Modify if needed: `/Users/ron/.config/superpowers/worktrees/CLIProxyAPI-fork/cpam-core-api-user-policy/sdk/api/handlers/handlers_stream_bootstrap_test.go`
  - Confirm stream bootstrap retry integration still works for Codex websocket startup.
- Modify if needed: `/Users/ron/.config/superpowers/worktrees/CLIProxyAPI-fork/cpam-core-api-user-policy/sdk/api/handlers/openai/openai_responses_websocket.go`
  - Delay auth pinning until a bootstrap succeeds and keep the last committed snapshot on failed turns.
- Modify if needed: `/Users/ron/.config/superpowers/worktrees/CLIProxyAPI-fork/cpam-core-api-user-policy/sdk/api/handlers/openai/openai_responses_websocket_test.go`
  - Regression coverage for failed-bootstrap pinning, retried-auth pinning, and quota-reset snapshot rules.
- Reference: `/Users/ron/.config/superpowers/worktrees/CLIProxyAPI-fork/cpam-core-api-user-policy/internal/api/server.go`
  - Canonical route reference: `v1.GET("/responses", openaiResponsesHandlers.ResponsesWebsocket)`.
- Reference: `/Users/ron/.config/superpowers/worktrees/CLIProxyAPI-fork/cpam-core-api-user-policy/internal/api/middleware/request_logging.go`
  - WebSocket upgrade logging reference.

### Operational References

- Reference: `/Volumes/Data/vscode/CPAM/docs/superpowers/specs/2026-03-21-gcphk-sg-provider-websocket-phase1-design.md`
- Reference: `/Volumes/Data/vscode/CPAM/docs/PRODUCTION_TOPOLOGY_AND_ROLLBACK_CN.md`
- Reference: `/Volumes/Data/vscode/CPAM/docs/OPERATIONS_CN.md`
- Reference: `/Volumes/Data/vscode/CPAM/docs/GCPHK_RUNTIME_TROUBLESHOOTING_CN.md`

---

### Task 1: Freeze the baseline and create rollback-safe execution space

**Files:**
- Create: `/Users/ron/.config/superpowers/worktrees/CPAM-gcphk-sg-provider-phase1`
- Reference: `/Volumes/Data/vscode/CPAM/docs/PRODUCTION_TOPOLOGY_AND_ROLLBACK_CN.md`
- Reference: `/Users/ron/.config/superpowers/worktrees/CLIProxyAPI-fork/cpam-core-api-user-policy`

- [ ] **Step 1: Record the dirty source repo state and leave it untouched**

Run: `git -C /Volumes/Data/vscode/CPAM status --short`
Expected: The unrelated UI/auth files are still dirty, and no cleanup or revert is performed.

- [ ] **Step 2: Create the clean `CPAM` execution worktree from the current branch**

Run: `BRANCH="$(git -C /Volumes/Data/vscode/CPAM branch --show-current)" && git -C /Volumes/Data/vscode/CPAM worktree add /Users/ron/.config/superpowers/worktrees/CPAM-gcphk-sg-provider-phase1 -b gcphk-sg-provider-phase1 "$BRANCH"`
Expected: `/Users/ron/.config/superpowers/worktrees/CPAM-gcphk-sg-provider-phase1` exists and `git -C /Users/ron/.config/superpowers/worktrees/CPAM-gcphk-sg-provider-phase1 status --short` is clean.

- [ ] **Step 3: Record the maintained backend worktree state before using it as the `sg` release source**

Run: `git -C /Users/ron/.config/superpowers/worktrees/CLIProxyAPI-fork/cpam-core-api-user-policy status --short`
Expected: The current backend worktree state is visible and can be compared before any additional edits.

- [ ] **Step 4: Record the currently running `sg` and `gcphk` containers and image digests**

Run: `ssh sg 'docker ps --format "table {{.Names}}\\t{{.Image}}\\t{{.ID}}\\t{{.Status}}" && echo && docker inspect -f "{{.Name}} {{.Image}}" cpam-codex'`
Expected: The current `sg` provider container and immutable image ID are visible for rollback.

Run: `ssh gcphk 'set -euo pipefail; docker ps --format "table {{.Names}}\\t{{.Image}}\\t{{.ID}}\\t{{.Status}}"; echo; WEB_CONTAINER=$(docker ps --filter "name=codex" --format "{{.Names}}" | head -n1); printf "GCPHK_WEB_CONTAINER=%s\n" "$WEB_CONTAINER"; docker inspect -f "{{.Name}} {{.Image}}" "$WEB_CONTAINER"'`
Expected: The current `gcphk` web container name is discovered and recorded as `<GCPHK_WEB_CONTAINER>`, and its immutable image ID is visible for rollback.

- [ ] **Step 5: Back up the current `sg` deployment inputs before any image update**

Run: `ssh sg 'set -euo pipefail; ts=$(date -u +%Y%m%dT%H%M%SZ); mkdir -p /home/ubuntu/backups; tar -C /home/ubuntu -czf "/home/ubuntu/backups/cpam-team.${ts}.tgz" cpam-team; printf "%s\n" "$ts"'`
Expected: A timestamped `/home/ubuntu/backups/cpam-team.<timestamp>.tgz` archive exists and contains `config.yaml`, `auths/`, `logs/`, and other current deployment inputs.

- [ ] **Step 6: Back up the current `gcphk` deployment inputs before any web deploy**

Run: `ssh gcphk 'set -euo pipefail; ts=$(date -u +%Y%m%dT%H%M%SZ); mkdir -p /home/gcp/backups; tar -C /home/gcp -czf "/home/gcp/backups/cpam-gcphk-clean.${ts}.tgz" cpam-gcphk-clean; printf "%s\n" "$ts"'`
Expected: A timestamped `/home/gcp/backups/cpam-gcphk-clean.<timestamp>.tgz` archive exists for rollback.

---

### Task 2: Write failing `gcphk` tests for the public `/v1/responses` WebSocket path

**Files:**
- Create: `/Users/ron/.config/superpowers/worktrees/CPAM-gcphk-sg-provider-phase1/docker/responses-websocket-proxy.mjs`
- Create: `/Users/ron/.config/superpowers/worktrees/CPAM-gcphk-sg-provider-phase1/tests/responsesWebSocketProxy.test.mjs`
- Create: `/Users/ron/.config/superpowers/worktrees/CPAM-gcphk-sg-provider-phase1/tests/responsesWebSocketServer.test.mjs`

- [ ] **Step 1: Write the first failing helper tests for exact-route and handshake policy gating**

Add tests like:
```js
test('only GET /v1/responses with Upgrade: websocket is treated as a websocket route', () => {});
test('disabled api keys are rejected before websocket upgrade', async () => {});
test('expired api keys are rejected before websocket upgrade', async () => {});
test('quota-blocked api keys are rejected before websocket upgrade', async () => {});
test('handshake policy failures return an HTTP error response and never dial upstream', async () => {});
```

- [ ] **Step 2: Run the helper test file and keep it red for missing behavior**

Run: `node --test /Users/ron/.config/superpowers/worktrees/CPAM-gcphk-sg-provider-phase1/tests/responsesWebSocketProxy.test.mjs`
Expected: FAIL because the helper module or expected exports do not exist yet.

- [ ] **Step 3: Extend the failing helper tests for per-turn model and usage behavior**

Add tests like:
```js
test('response.create rejects a model outside the api-user allowlist', async () => {});
test('response.append inherits the last committed model and fails closed when it cannot', async () => {});
test('response.create re-runs api-user policy after the socket is already open', async () => {});
test('response.append re-runs quota and expiry policy for every turn', async () => {});
test('malformed or non-JSON websocket frames fail closed locally', async () => {});
test('unknown request frame types fail closed locally', async () => {});
test('frames missing required fields fail closed locally', async () => {});
test('upstream websocket uses the provider credential instead of the client api key', async () => {});
test('response.completed usage is recorded through recordUsageEvent', () => {});
test('error-only turns record a failed request event without committing usage from a later turn', () => {});
```

- [ ] **Step 4: Re-run the helper test file and keep the failures targeted**

Run: `node --test /Users/ron/.config/superpowers/worktrees/CPAM-gcphk-sg-provider-phase1/tests/responsesWebSocketProxy.test.mjs`
Expected: FAIL with assertion failures or missing exports, not syntax errors.

- [ ] **Step 5: Write the failing server-wiring tests that protect the existing HTTP path**

Add tests like:
```js
test('plain HTTP POST /v1/responses still uses proxyBackendRequest', async () => {});
test('the server installs an upgrade handler only for /v1/responses', async () => {});
test('the public route remains /v1/responses and never /v1/responses/ws', async () => {});
```

- [ ] **Step 6: Run both new test files to confirm the whole `gcphk` WebSocket slice is red**

Run: `node --test /Users/ron/.config/superpowers/worktrees/CPAM-gcphk-sg-provider-phase1/tests/responsesWebSocketProxy.test.mjs /Users/ron/.config/superpowers/worktrees/CPAM-gcphk-sg-provider-phase1/tests/responsesWebSocketServer.test.mjs`
Expected: FAIL because `server.mjs` still has no `upgrade` handling and the helper implementation is missing.

---

### Task 3: Implement the smallest `gcphk` WebSocket proxy that satisfies the red tests

**Files:**
- Modify: `/Users/ron/.config/superpowers/worktrees/CPAM-gcphk-sg-provider-phase1/docker/responses-websocket-proxy.mjs`
- Modify: `/Users/ron/.config/superpowers/worktrees/CPAM-gcphk-sg-provider-phase1/docker/server.mjs`
- Modify: `/Users/ron/.config/superpowers/worktrees/CPAM-gcphk-sg-provider-phase1/Dockerfile`
- Modify: `/Users/ron/.config/superpowers/worktrees/CPAM-gcphk-sg-provider-phase1/package.json`
- Modify: `/Users/ron/.config/superpowers/worktrees/CPAM-gcphk-sg-provider-phase1/package-lock.json`
- Modify: `/Users/ron/.config/superpowers/worktrees/CPAM-gcphk-sg-provider-phase1/scripts/deploy_gcphk_preserve_env.sh`

- [ ] **Step 1: Implement only the helper surface required by the failing tests**

Start with a small module surface:
```js
export const isResponsesWebSocketUpgrade = (req) => {};
export const evaluateResponsesHandshake = async (ctx) => {};
export const resolveRequestedModelForWebSocketFrame = (frame, lastCommittedRequest) => {};
export const buildUpstreamWebSocketHeaders = ({ incomingHeaders, providerHeaders }) => {};
export const usageEventFromResponsesTerminalFrame = ({ apiKey, requestedModel, frame, statusCode }) => {};
export const handleResponsesWebSocketUpgrade = async (ctx) => {};
```
The helper must reuse the existing policy functions from `server.mjs` instead of duplicating policy rules. Call the existing helpers explicitly:
```js
extractApiKeyFromHeaders(req.headers)
getApiUserPolicyByApiKey(apiKey)
getAllowedModelsForApiKey(apiKey)
checkApiUserRuntimePolicy(policy, apiKey, pathname, method)
recordUsageEvent(apiKey, event)
```
It must also strip the downstream client `Authorization` header before dialing upstream and replace it with the configured provider credential/header set used for normal `gcphk -> sg` provider requests. Malformed JSON, unknown `type`, or missing required fields must fail closed locally and must never be forwarded upstream.

- [ ] **Step 2: Wire `server.on('upgrade', ...)` in `docker/server.mjs` without changing the HTTP request handler**

Use the exact public route:
```js
server.on('upgrade', async (req, socket, head) => {
  if (!isResponsesWebSocketUpgrade(req)) {
    socket.destroy();
    return;
  }
  await handleResponsesWebSocketUpgrade({ req, socket, head, backendBaseUrl, runtimeApiPrefix, ...existingHelpers });
});
```
Keep `proxyBackendRequest(req, res, ...)` unchanged for normal HTTP requests. The upstream WebSocket dial must follow the same trust boundary as HTTP provider calls: authenticate to `sg` with the configured provider credential only, and never forward the downstream client API key upstream as the provider credential.

For upgrade handling:
```js
if (!isResponsesWebSocketUpgrade(req)) {
  socket.destroy();
  return;
}
const handshakeDecision = await evaluateResponsesHandshake(...);
if (handshakeDecision.blocked) {
  socket.write(`HTTP/1.1 ${handshakeDecision.statusCode} Forbidden\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n${JSON.stringify(handshakeDecision.payload)}`);
  socket.destroy();
  return;
}
```
Do not dial upstream until handshake policy passes. After the socket is open, re-run the per-turn policy checks for every `response.create` and `response.append`.

- [ ] **Step 3: Add the runtime WebSocket dependency and package the helper in the smallest container-safe way**

Run: `npm -C /Users/ron/.config/superpowers/worktrees/CPAM-gcphk-sg-provider-phase1 install ws@8.18.3`
Expected: `package.json` and `package-lock.json` are updated with the exact runtime dependency used by the helper and smoke tests.

Make these minimum packaging changes:
```dockerfile
COPY docker ./docker
CMD ["node", "docker/server.mjs"]
```
and install the runtime WebSocket library used by the helper so both local `node --test` and container runtime can import it.

- [ ] **Step 4: Update the `gcphk` deploy script so the helper ships to the server**

Change the sync behavior from:
```bash
rsync -az "$REPO_DIR/docker/server.mjs" "$HOST:$REMOTE_DIR/docker/server.mjs"
```
to syncing the whole `docker/` directory so `responses-websocket-proxy.mjs` is present remotely during `docker compose build`.

- [ ] **Step 5: Run the focused WebSocket tests until they pass**

Run: `node --test /Users/ron/.config/superpowers/worktrees/CPAM-gcphk-sg-provider-phase1/tests/responsesWebSocketProxy.test.mjs /Users/ron/.config/superpowers/worktrees/CPAM-gcphk-sg-provider-phase1/tests/responsesWebSocketServer.test.mjs`
Expected: PASS.

- [ ] **Step 6: Run the lightweight repo test suite and build after the new green state**

Run: `node --test /Users/ron/.config/superpowers/worktrees/CPAM-gcphk-sg-provider-phase1/tests/*.test.ts /Users/ron/.config/superpowers/worktrees/CPAM-gcphk-sg-provider-phase1/tests/*.test.mjs`
Expected: PASS for the existing utility tests plus the new WebSocket tests.

Run: `npm -C /Users/ron/.config/superpowers/worktrees/CPAM-gcphk-sg-provider-phase1 run build`
Expected: PASS and `dist/` rebuilds successfully.

- [ ] **Step 7: Commit only the `gcphk` WebSocket proxy changes**

Run: `git -C /Users/ron/.config/superpowers/worktrees/CPAM-gcphk-sg-provider-phase1 add docker/server.mjs docker/responses-websocket-proxy.mjs Dockerfile package.json package-lock.json scripts/deploy_gcphk_preserve_env.sh tests/responsesWebSocketProxy.test.mjs tests/responsesWebSocketServer.test.mjs && git -C /Users/ron/.config/superpowers/worktrees/CPAM-gcphk-sg-provider-phase1 commit -m "feat: proxy responses websocket through gcphk"`
Expected: A focused commit is created without staging the unrelated dirty files from `/Volumes/Data/vscode/CPAM`.

---

### Task 4: Verify or finish the `sg` backend bootstrap-failover fix set

**Files:**
- Modify if needed: `/Users/ron/.config/superpowers/worktrees/CLIProxyAPI-fork/cpam-core-api-user-policy/internal/runtime/executor/codex_websockets_failover.go`
- Modify if needed: `/Users/ron/.config/superpowers/worktrees/CLIProxyAPI-fork/cpam-core-api-user-policy/internal/runtime/executor/codex_websockets_failover_test.go`
- Modify if needed: `/Users/ron/.config/superpowers/worktrees/CLIProxyAPI-fork/cpam-core-api-user-policy/internal/runtime/executor/codex_websockets_executor.go`
- Modify if needed: `/Users/ron/.config/superpowers/worktrees/CLIProxyAPI-fork/cpam-core-api-user-policy/internal/runtime/executor/codex_websockets_executor_test.go`
- Modify if needed: `/Users/ron/.config/superpowers/worktrees/CLIProxyAPI-fork/cpam-core-api-user-policy/sdk/api/handlers/handlers_stream_bootstrap_test.go`
- Modify if needed: `/Users/ron/.config/superpowers/worktrees/CLIProxyAPI-fork/cpam-core-api-user-policy/sdk/api/handlers/openai/openai_responses_websocket.go`
- Modify if needed: `/Users/ron/.config/superpowers/worktrees/CLIProxyAPI-fork/cpam-core-api-user-policy/sdk/api/handlers/openai/openai_responses_websocket_test.go`

Current evidence says this worktree already contains the intended fix. Treat this task as verification-first: if the targeted tests already pass, do not rewrite the backend. Only make code changes if the worktree no longer matches the verified state.

- [ ] **Step 1: Run the focused executor tests that gate pre-first-payload retry behavior**

Run: `cd /Users/ron/.config/superpowers/worktrees/CLIProxyAPI-fork/cpam-core-api-user-policy && go test ./internal/runtime/executor -run 'TestCodexWebsocketBootstrap|TestNewProxyAwareWebsocketDialer'`
Expected: PASS. If it fails, keep the failure output and continue with the next steps as the red state.

- [ ] **Step 2: Run the stream-bootstrap handler tests that gate “retry before first payload, never after”**

Run: `cd /Users/ron/.config/superpowers/worktrees/CLIProxyAPI-fork/cpam-core-api-user-policy && go test ./sdk/api/handlers -run 'TestExecuteStreamWithAuthManager_(RetriesBeforeFirstByte|DoesNotRetryAfterFirstByte|SelectedAuthCallbackReceivesAuthID)'`
Expected: PASS. If it fails, treat that as the missing behavior to implement.

- [ ] **Step 3: Run the Responses WebSocket handler tests that gate pinning and snapshot rules**

Run: `cd /Users/ron/.config/superpowers/worktrees/CLIProxyAPI-fork/cpam-core-api-user-policy && go test ./sdk/api/handlers/openai -run 'TestResponsesWebsocket(DoesNotPinFailedBootstrapAuth|PinsRetriedAuthAfterSuccessfulBootstrap|QuotaFailureUnpinsAuthAndKeepsLastSuccessfulSnapshot|PinsOnlyWebsocketCapableAuth)'`
Expected: PASS. If it fails, this is the red state for the minimal backend patch.

- [ ] **Step 4: If any of the three targeted suites are red, make only the minimum backend changes**

Keep the patch bounded to:
```go
func classifyCodexWebsocketBootstrapFailure(resp *http.Response, payload []byte, err error) (error, bool) {}
func shouldInvalidateCodexSessionBeforeFirstByte(err error) bool {}
```
plus delayed auth pinning in `openai_responses_websocket.go`:
```go
selectedAuthID := ""
pinnedAuthID := ""
// only set pinnedAuthID = selectedAuthID after a successful bootstrap
```
Do not add a second retry scheduler, a new public route, or any retry after the first client-visible non-error event.

- [ ] **Step 5: Re-run the same targeted Go tests until all three slices are green**

Run: `cd /Users/ron/.config/superpowers/worktrees/CLIProxyAPI-fork/cpam-core-api-user-policy && go test ./internal/runtime/executor ./sdk/api/handlers ./sdk/api/handlers/openai -run 'TestCodexWebsocketBootstrap|TestNewProxyAwareWebsocketDialer|TestExecuteStreamWithAuthManager_(RetriesBeforeFirstByte|DoesNotRetryAfterFirstByte|SelectedAuthCallbackReceivesAuthID)|TestResponsesWebsocket(DoesNotPinFailedBootstrapAuth|PinsRetriedAuthAfterSuccessfulBootstrap|QuotaFailureUnpinsAuthAndKeepsLastSuccessfulSnapshot|PinsOnlyWebsocketCapableAuth)'`
Expected: PASS.

- [ ] **Step 6: Build the backend image that will be promoted to `sg`**

Run: `docker build -t <DOCKERHUB_NAMESPACE>/cli-proxy-api:gcphk-sg-ws-phase1-20260321 /Users/ron/.config/superpowers/worktrees/CLIProxyAPI-fork/cpam-core-api-user-policy`
Expected: Docker image build succeeds and is ready to be pushed or loaded onto `sg`.

---

### Task 5: Validate the full chain locally in containers before touching `sg` or `gcphk`

**Files:**
- Reference: `/Users/ron/.config/superpowers/worktrees/CPAM-gcphk-sg-provider-phase1/docker-compose.yml`
- Reference: `/Users/ron/.config/superpowers/worktrees/CPAM-gcphk-sg-provider-phase1/Dockerfile`
- Reference: `/Users/ron/.config/superpowers/worktrees/CLIProxyAPI-fork/cpam-core-api-user-policy/Dockerfile`
- Create (untracked): `/Users/ron/.config/superpowers/worktrees/CPAM-gcphk-sg-provider-phase1/.tmp/gcphk-sg-phase1/config.yaml`
- Create (untracked): `/Users/ron/.config/superpowers/worktrees/CPAM-gcphk-sg-provider-phase1/.tmp/gcphk-sg-phase1/auths/`
- Create (untracked): `/Users/ron/.config/superpowers/worktrees/CPAM-gcphk-sg-provider-phase1/.tmp/gcphk-sg-phase1/runtime/`
- Create (untracked): `/Users/ron/.config/superpowers/worktrees/CPAM-gcphk-sg-provider-phase1/.tmp/gcphk-sg-phase1/docker-compose.override.yml`

- [ ] **Step 1: Copy safe local test data from `sg` without mutating the live source**

Run: `mkdir -p /Users/ron/.config/superpowers/worktrees/CPAM-gcphk-sg-provider-phase1/.tmp/gcphk-sg-phase1/{auths,logs,runtime} && scp sg:/home/ubuntu/cpam-team/config.yaml /Users/ron/.config/superpowers/worktrees/CPAM-gcphk-sg-provider-phase1/.tmp/gcphk-sg-phase1/config.yaml && rsync -az sg:/home/ubuntu/cpam-team/auths/ /Users/ron/.config/superpowers/worktrees/CPAM-gcphk-sg-provider-phase1/.tmp/gcphk-sg-phase1/auths/`
Expected: Local copied fixtures exist under `.tmp/gcphk-sg-phase1/` and the live `/home/ubuntu/cpam-team` directory on `sg` is unchanged.

- [ ] **Step 2: Write a temporary local compose override that points the stack at the copied data and local backend image**

Create `/Users/ron/.config/superpowers/worktrees/CPAM-gcphk-sg-provider-phase1/.tmp/gcphk-sg-phase1/docker-compose.override.yml` with:
```yaml
services:
  cli-proxy-api:
    image: <DOCKERHUB_NAMESPACE>/cli-proxy-api:gcphk-sg-ws-phase1-20260321
    pull_policy: never
    volumes:
      - ./.tmp/gcphk-sg-phase1/config.yaml:/CLIProxyAPI/config.yaml
      - ./.tmp/gcphk-sg-phase1/auths:/root/.cli-proxy-api
      - ./.tmp/gcphk-sg-phase1/logs:/CLIProxyAPI/logs
  cpamc-web:
    volumes:
      - ./.tmp/gcphk-sg-phase1/config.yaml:/app/backend-config.yaml
      - ./.tmp/gcphk-sg-phase1/runtime:/app/runtime
```

- [ ] **Step 3: Build the local `cpamc-web` image from the clean worktree**

Run: `docker build -t cpamc-web:gcphk-sg-ws-phase1 /Users/ron/.config/superpowers/worktrees/CPAM-gcphk-sg-provider-phase1`
Expected: The image builds successfully and includes the new `docker/responses-websocket-proxy.mjs` helper.

- [ ] **Step 4: Start the full local stack with the override**

Run: `cd /Users/ron/.config/superpowers/worktrees/CPAM-gcphk-sg-provider-phase1 && docker compose -f docker-compose.yml -f .tmp/gcphk-sg-phase1/docker-compose.override.yml up -d --build`
Expected: `cpam-db`, `cli-proxy-api`, and `cpamc-web` all start and `cpamc-web` can reach the local backend image.

- [ ] **Step 5: Run local HTTP smoke checks first**

Run: `curl -sS http://127.0.0.1:28082/api/health | jq '.status,.backendConfigured'`
Expected: JSON shows `"ok"` and `true`.

Run: `curl -sS -H "Authorization: Bearer <LOCAL_CLIENT_KEY>" http://127.0.0.1:28082/v1/models | jq '.data | length'`
Expected: Returns a model list filtered by `gcphk` policy.

Run: `curl -sS -H "Authorization: Bearer <LOCAL_CLIENT_KEY>" -H "Content-Type: application/json" -X POST http://127.0.0.1:28082/v1/responses -d '{"model":"gpt-5.4","input":"Reply with exactly: ok"}' | jq '.output[0].content[0].text // .response.output[0].content[0].text'`
Expected: Returns `ok` or the equivalent normalized response text.

- [ ] **Step 6: Run the local WebSocket smoke check on the exact public route**

Run:
```bash
node --input-type=module <<'EOF'
import WebSocket from 'ws';

const ws = new WebSocket('ws://127.0.0.1:28082/v1/responses', {
  headers: { Authorization: 'Bearer <LOCAL_CLIENT_KEY>' }
});

ws.on('open', () => {
  ws.send(JSON.stringify({
    type: 'response.create',
    model: 'gpt-5.4',
    input: 'Reply with exactly: ok'
  }));
});

ws.on('message', (data) => {
  const text = String(data);
  console.log(text);
  if (text.includes('"type":"response.completed"')) {
    ws.close();
  }
});

ws.on('close', () => process.exit(0));
ws.on('error', (err) => {
  console.error(err);
  process.exit(1);
});
EOF
```
Expected: The stream emits non-error Responses frames ending in `response.completed`.

- [ ] **Step 7: Run the local deny-path drills required by the spec**

Use temporary drill keys in the copied `.tmp/gcphk-sg-phase1/config.yaml`, following the same policy patterns from `/Volumes/Data/vscode/CPAM/docs/OPERATIONS_CN.md`, then verify:

Run: `curl -sS -i -H "Authorization: Bearer <DISABLED_TEST_KEY>" http://127.0.0.1:28082/v1/models | sed -n '1,20p'`
Expected: `403` with `api_key_disabled`.

Run: `curl -sS -i -H "Authorization: Bearer <EXPIRED_TEST_KEY>" http://127.0.0.1:28082/v1/models | sed -n '1,20p'`
Expected: `403` with `api_key_expired`.

Run: `curl -sS -i -H "Authorization: Bearer <QUOTA_TEST_KEY>" -H "Content-Type: application/json" -X POST http://127.0.0.1:28082/v1/chat/completions -d '{"model":"gpt-5.4","messages":[{"role":"user","content":"ping"}],"max_tokens":8}' | sed -n '1,40p'`
Expected: `429` with `quota_exceeded` once the drill threshold is reached.

- [ ] **Step 8: Tear down the local stack but keep the copied fixtures for comparison**

Run: `cd /Users/ron/.config/superpowers/worktrees/CPAM-gcphk-sg-provider-phase1 && docker compose -f docker-compose.yml -f .tmp/gcphk-sg-phase1/docker-compose.override.yml down`
Expected: Local containers stop cleanly and the copied `.tmp/gcphk-sg-phase1/` fixtures remain for later diffing if rollout fails.

---

### Task 6: Promote the verified backend image to `sg` and validate provider behavior there first

**Files:**
- Reference: `/Users/ron/.config/superpowers/worktrees/CLIProxyAPI-fork/cpam-core-api-user-policy/Dockerfile`
- Reference: `/Volumes/Data/vscode/CPAM/docs/PRODUCTION_TOPOLOGY_AND_ROLLBACK_CN.md`
- Create (remote, temporary): `/home/ubuntu/cpam-team/docker-compose.ws-phase1.override.yml`

- [ ] **Step 1: Push the tested backend image to Docker Hub with a rollback-safe tag**

Run: `docker push <DOCKERHUB_NAMESPACE>/cli-proxy-api:gcphk-sg-ws-phase1-20260321`
Expected: The exact tested image is available remotely by tag and digest.

- [ ] **Step 2: Record the current `sg` rollback image, compose service name, and deployment files one more time right before change**

Run: `ssh sg 'set -euo pipefail; cd /home/ubuntu/cpam-team; docker inspect -f "{{.Image}}" cpam-codex; echo; docker compose config --services; echo; ls -ld /home/ubuntu/cpam-team /home/ubuntu/cpam-team/config.yaml /home/ubuntu/cpam-team/auths'`
Expected: The running image digest, the actual compose service names, and the current deployment paths are visible immediately before the update. Record the service that backs port `28080` as `<SG_SERVICE_28080>`.

- [ ] **Step 3: Create a temporary compose override that explicitly points `sg` at the new image tag**

Run:
```bash
ssh sg 'set -euo pipefail; cd /home/ubuntu/cpam-team; cat > docker-compose.ws-phase1.override.yml <<EOF
services:
  <SG_SERVICE_28080>:
    image: <DOCKERHUB_NAMESPACE>/cli-proxy-api:gcphk-sg-ws-phase1-20260321
EOF
sed -n "1,40p" docker-compose.ws-phase1.override.yml'
```
Expected: `/home/ubuntu/cpam-team/docker-compose.ws-phase1.override.yml` exists and clearly pins only the `28080` provider service to the tested image tag.

- [ ] **Step 4: Recreate only the `28080` provider service with the temporary override**

Run: `ssh sg 'set -euo pipefail; cd /home/ubuntu/cpam-team; docker compose -f docker-compose.yml -f docker-compose.ws-phase1.override.yml pull <SG_SERVICE_28080>; docker compose -f docker-compose.yml -f docker-compose.ws-phase1.override.yml up -d --no-deps <SG_SERVICE_28080>'`
Expected: Only the service behind `28080` is recreated, and `docker inspect -f "{{.Image}}" cpam-codex` now matches the new pushed tag/digest.

- [ ] **Step 5: Validate the `sg` provider locally on `sg` before involving `gcphk`**

Run: `ssh sg 'curl -sk https://127.0.0.1:28080/v1/models | jq ".data | length"'`
Expected: A non-zero model count is returned.

Run: `ssh sg 'curl -sk -H "Authorization: Bearer <SG_PROVIDER_KEY>" -H "Content-Type: application/json" -X POST https://127.0.0.1:28080/v1/responses -d "{\"model\":\"gpt-5.4\",\"input\":\"Reply with exactly: ok\"}" | jq ".output[0].content[0].text // .response.output[0].content[0].text"'`
Expected: Returns `ok` or the equivalent normalized response text.

- [ ] **Step 6: Validate the exact provider WebSocket route directly against `sg`**

Run:
```bash
node --input-type=module <<'EOF'
import WebSocket from 'ws';

const ws = new WebSocket('wss://sg.fansoar.com:28080/v1/responses', {
  rejectUnauthorized: false,
  headers: { Authorization: 'Bearer <SG_PROVIDER_KEY>' }
});

ws.on('open', () => {
  ws.send(JSON.stringify({
    type: 'response.create',
    model: 'gpt-5.4',
    input: 'Reply with exactly: ok'
  }));
});

ws.on('message', (data) => {
  const text = String(data);
  console.log(text);
  if (text.includes('"type":"response.completed"')) {
    ws.close();
  }
});

ws.on('close', () => process.exit(0));
ws.on('error', (err) => {
  console.error(err);
  process.exit(1);
});
EOF
```
Expected: `sg` emits normal Responses events from `GET /v1/responses` and ends with `response.completed`.

- [ ] **Step 7: If any `sg` validation fails, roll back `sg` immediately before touching `gcphk`**

Run: `ssh sg 'set -euo pipefail; cd /home/ubuntu/cpam-team; rm -f docker-compose.ws-phase1.override.yml; docker compose up -d --no-deps <SG_SERVICE_28080>; docker inspect -f "{{.Image}}" cpam-codex'`
Expected: `sg` is recreated from the original compose definition again, and the running image no longer points at the temporary phase-1 override tag. If the base deployment files were changed too, restore `/home/ubuntu/backups/cpam-team.<timestamp>.tgz` before rerunning this command.

---

### Task 7: Deploy the new `gcphk` web proxy, prove public behavior, and verify management is still protected

**Files:**
- Modify: `/Users/ron/.config/superpowers/worktrees/CPAM-gcphk-sg-provider-phase1/scripts/deploy_gcphk_preserve_env.sh`
- Reference: `/Volumes/Data/vscode/CPAM/docs/OPERATIONS_CN.md`
- Reference: `/Volumes/Data/vscode/CPAM/docs/GCPHK_RUNTIME_TROUBLESHOOTING_CN.md`

- [ ] **Step 1: Deploy the tested `gcphk` worktree with the repo script**

Run: `npm -C /Users/ron/.config/superpowers/worktrees/CPAM-gcphk-sg-provider-phase1 run deploy:gcphk`
Expected: The script syncs `dist/`, `Dockerfile`, `docker-compose.yml`, and the full `docker/` directory, rebuilds only `cpamc-web`, and shows fresh logs for the discovered `<GCPHK_WEB_CONTAINER>`.

- [ ] **Step 2: Confirm the remote `gcphk` container is healthy and still attached to the backend network**

Run: `ssh gcphk 'set -euo pipefail; cd /home/gcp/cpam-gcphk-clean; docker compose ps; WEB_CONTAINER=$(docker ps --filter "name=codex" --format "{{.Names}}" | head -n1); printf "GCPHK_WEB_CONTAINER=%s\n" "$WEB_CONTAINER"; docker logs --tail 80 "$WEB_CONTAINER"'`
Expected: `<GCPHK_WEB_CONTAINER>` is `Up`, logs show the normal startup line, and there is no missing-module error for the new helper.

- [ ] **Step 3: Confirm the reverse proxy still forwards WebSocket upgrades**

Run: `ssh gcphk 'for f in /opt/1panel/www/sites/*/proxy/root.conf; do echo "== $f =="; rg -n "proxy_http_version 1.1|proxy_set_header Upgrade|proxy_set_header Connection" "$f" || true; done'`
Expected: The site configs serving `api.noone.pub` and `app.fansoar.com` show `proxy_http_version 1.1` plus `Upgrade` / `Connection` forwarding for WebSocket pass-through.

- [ ] **Step 4: Run public HTTP smoke tests on the primary entrypoint**

Run: `curl -sS https://api.noone.pub/v1/models -H "Authorization: Bearer <CLIENT_API_KEY>" | jq '.data | length'`
Expected: Non-zero model count.

Run: `curl -sS https://api.noone.pub/v1/chat/completions -H "Authorization: Bearer <CLIENT_API_KEY>" -H "Content-Type: application/json" -d '{"model":"gpt-5.4","messages":[{"role":"user","content":"Reply with exactly: ok"}],"max_tokens":8}' | jq -r '.choices[0].message.content'`
Expected: `ok`.

Run: `curl -sS https://api.noone.pub/v1/responses -H "Authorization: Bearer <CLIENT_API_KEY>" -H "Content-Type: application/json" -d '{"model":"gpt-5.4","input":"Reply with exactly: ok"}' | jq '.output[0].content[0].text // .response.output[0].content[0].text'`
Expected: `ok` or the equivalent normalized response text.

- [ ] **Step 5: Run the public WebSocket smoke test on the exact route**

Run:
```bash
node --input-type=module <<'EOF'
import WebSocket from 'ws';

const ws = new WebSocket('wss://api.noone.pub/v1/responses', {
  headers: { Authorization: 'Bearer <CLIENT_API_KEY>' }
});

ws.on('open', () => {
  ws.send(JSON.stringify({
    type: 'response.create',
    model: 'gpt-5.4',
    input: 'Reply with exactly: ok'
  }));
});

ws.on('message', (data) => {
  const text = String(data);
  console.log(text);
  if (text.includes('"type":"response.completed"')) {
    ws.close();
  }
});

ws.on('close', () => process.exit(0));
ws.on('error', (err) => {
  console.error(err);
  process.exit(1);
});
EOF
```
Expected: The public route upgrades successfully and returns normal Responses events ending in `response.completed`.

- [ ] **Step 6: Verify compatibility entrypoint and management protection did not regress**

Run: `curl -sS -i https://app.fansoar.com/v1/models -H "Authorization: Bearer <CLIENT_API_KEY>" | sed -n '1,20p'`
Expected: `200` and JSON content, confirming compatibility path still works.

Run: `curl -sS -i https://app.fansoar.com/v0/management/config | sed -n '1,20p'`
Expected: `401` with `missing management key`, proving public runtime access cannot bypass management auth.

Run: `curl -sS -i https://app.fansoar.com/v0/management/api-user-management/users -H "Authorization: Bearer <CLIENT_API_KEY>" | sed -n '1,20p'`
Expected: `401` or `403`; a normal client API key must not access API-user management.

Run: `curl -sS https://app.fansoar.com/v0/management/config -H "Authorization: Bearer <MANAGEMENT_KEY>" | jq '.providers | length'`
Expected: A normal management JSON payload, confirming the protected surface still works for authorized admins.

- [ ] **Step 7: Roll back immediately if any release gate fails**

Rollback triggers:
- `GET /v1/models` regresses on `https://api.noone.pub/v1`
- `POST /v1/chat/completions` regresses
- `POST /v1/responses` regresses
- `GET /v1/responses` WebSocket still fails
- management endpoints are reachable with a client API key or without a management key
- API-user limits or usage accounting stop applying

Run for `gcphk` rollback: `ssh gcphk 'set -euo pipefail; cd /home/gcp/cpam-gcphk-clean; tar -C /home/gcp -xzf /home/gcp/backups/cpam-gcphk-clean.<timestamp>.tgz; docker compose up -d --build cpamc-web'`
Expected: `gcphk` returns to the last known-good deployment input set.

Run for `sg` rollback if needed too: `ssh sg 'set -euo pipefail; cd /home/ubuntu/cpam-team; rm -f docker-compose.ws-phase1.override.yml; tar -C /home/ubuntu -xzf /home/ubuntu/backups/cpam-team.<timestamp>.tgz; docker compose up -d --no-deps <SG_SERVICE_28080>; docker inspect -f "{{.Image}}" cpam-codex'`
Expected: `sg` returns to the last known-good provider build and data set, and the temporary override no longer influences the running service.

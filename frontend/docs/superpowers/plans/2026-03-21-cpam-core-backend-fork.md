# CPAM Core Backend Fork Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build `CPAM Core` as a new parallel stack by forking `CLIProxyAPI`, adding a Codex WebSocket bootstrap failover workaround in the backend, fixing `CPAM` auth-file websocket serialization, validating locally with copied `cpam-team` data, and preparing a rollback-safe `sg` deployment plus `gcphk` proxy-only cutover.

**Architecture:** Keep the policy and management layer in our modified `cpamc-web`, but move the actual Codex WebSocket recovery logic into a forked `CLIProxyAPI` backend. Reuse the backend's existing auth manager, bootstrap retry semantics, and Responses WebSocket handler instead of creating a new parallel scheduler. Deploy the new stack in parallel on `sg`, and reduce `gcphk` to OpenResty reverse proxy after validation.

**Tech Stack:** Go 1.26, `go test`, Node.js ESM, TypeScript, `node:test`, Docker, Docker Compose, existing `CPAM` deployment scripts, existing `CLIProxyAPI` auth manager / Responses WebSocket handlers.

---

## File Map

### CPAM Repo

- Create: `/Volumes/Data/vscode/CPAM/src/features/authFiles/prefixProxyEditorJson.ts`
  - Pure helper to normalize auth-file JSON for Codex websocket flags; read legacy `websocket`, write canonical `websockets`.
- Modify: `/Volumes/Data/vscode/CPAM/src/features/authFiles/hooks/useAuthFilesPrefixProxyEditor.ts`
  - Replace inline JSON read/write logic with the helper and align internal state naming with `websockets`.
- Modify: `/Volumes/Data/vscode/CPAM/src/features/authFiles/components/AuthFilesPrefixProxyEditorModal.tsx`
  - Keep UI labels the same but bind to canonical websocket state.
- Create: `/Volumes/Data/vscode/CPAM/tests/prefixProxyEditorJson.test.ts`
  - Node tests for legacy read compatibility and canonical write behavior.
- Create: `/Volumes/Data/vscode/CPAM/deployments/local/cpam-core/docker-compose.yml`
  - Local stack for `cpam-core-web`, `cpam-core-backend`, and supporting runtime mounts.
- Create: `/Volumes/Data/vscode/CPAM/deployments/local/cpam-core/.env.example`
  - Local environment variables for images, ports, and copied test data paths.
- Create: `/Volumes/Data/vscode/CPAM/deployments/local/cpam-core/.gitignore`
  - Ignore copied auth/config/runtime fixtures.
- Create: `/Volumes/Data/vscode/CPAM/deployments/sg/cpam-core/docker-compose.yml`
  - Parallel `sg` runtime definition for `cpam-core-web` and `cpam-core-backend`.
- Create: `/Volumes/Data/vscode/CPAM/deployments/sg/cpam-core/.env.example`
  - `sg` env template covering ports, image tags, runtime paths, and management secrets.
- Create: `/Volumes/Data/vscode/CPAM/deployments/sg/cpam-core/README_CN.md`
  - Human-readable deploy / rollback notes for the new stack.
- Create: `/Volumes/Data/vscode/CPAM/scripts/prepare_cpam_core_testdata.sh`
  - Copy `cpam-team` data into a local test fixture directory without mutating the source.
- Create: `/Volumes/Data/vscode/CPAM/scripts/deploy_sg_cpam_core.sh`
  - Backup-aware `sg` deployment helper for the new parallel stack.

### CLIProxyAPI Fork Repo

- Create: `/Volumes/Data/vscode/CLIProxyAPI-fork`
  - Local fork checkout for backend work.
- Modify: `/Volumes/Data/vscode/CLIProxyAPI-fork/internal/runtime/executor/codex_websockets_executor.go`
  - Surface retryable bootstrap failures in a way the existing auth manager and stream bootstrap retry path can consume.
- Create: `/Volumes/Data/vscode/CLIProxyAPI-fork/internal/runtime/executor/codex_websockets_failover.go`
  - Small helper for retryable Codex WebSocket bootstrap error classification and session invalidation rules.
- Create: `/Volumes/Data/vscode/CLIProxyAPI-fork/internal/runtime/executor/codex_websockets_failover_test.go`
  - Unit tests for classification and retry boundaries.
- Modify: `/Volumes/Data/vscode/CLIProxyAPI-fork/internal/runtime/executor/codex_websockets_executor_test.go`
  - Extend existing executor coverage for bootstrap error handling.
- Modify: `/Volumes/Data/vscode/CLIProxyAPI-fork/sdk/api/handlers/handlers_stream_bootstrap_test.go`
  - Prove auth manager retry still applies to Codex WebSocket startup failures before first byte.
- Modify: `/Volumes/Data/vscode/CLIProxyAPI-fork/sdk/api/handlers/openai/openai_responses_websocket.go`
  - Delay auth pinning until a request succeeds, so a failed bootstrap auth does not get pinned.
- Modify: `/Volumes/Data/vscode/CLIProxyAPI-fork/sdk/api/handlers/openai/openai_responses_websocket_test.go`
  - Cover failed-bootstrap pinning, successful retry pinning, and follow-up request behavior.

---

### Task 1: Prepare isolated workspaces and record baselines

**Files:**
- Create: `/Volumes/Data/vscode/CLIProxyAPI-fork`
- Create: `/Volumes/Data/vscode/CPAM/deployments/local/cpam-core/.gitignore`
- Create: `/Volumes/Data/vscode/CPAM/docs/superpowers/plans/2026-03-21-cpam-core-backend-fork.md`

- [ ] **Step 1: Record the current `CPAM` worktree state without touching user edits**

Run: `git -C /Volumes/Data/vscode/CPAM status --short`
Expected: Existing unrelated local changes remain visible and are left untouched.

- [ ] **Step 2: Create the backend fork workspace at the agreed fixed path**

Run: `git clone https://github.com/<your-org-or-user>/CLIProxyAPI.git /Volumes/Data/vscode/CLIProxyAPI-fork`
Expected: `/Volumes/Data/vscode/CLIProxyAPI-fork` exists as the local backend workspace.

- [ ] **Step 3: Create a feature branch for the backend workaround**

Run: `git -C /Volumes/Data/vscode/CLIProxyAPI-fork checkout -b cpam-core-codex-ws-failover`
Expected: `git -C /Volumes/Data/vscode/CLIProxyAPI-fork branch --show-current` prints `cpam-core-codex-ws-failover`.

- [ ] **Step 4: Verify the backend Go toolchain is available before planning test execution around it**

Run: `go version`
Expected: Go `1.26.x`, or a clear signal that Go tests must run inside a containerized toolchain later.

- [ ] **Step 5: Record the current `sg` source data baseline that will be copied for testing**

Run: `ssh sg 'find /home/ubuntu/cpam-team -maxdepth 2 \\( -type f -o -type d \\) | sed -n "1,80p"'`
Expected: `config.yaml`, `auths/`, certs, and logs under `/home/ubuntu/cpam-team` are confirmed before copying.

- [ ] **Step 6: Record the current `gcphk` entrypoint baseline before any future proxy-only cutover**

Run: `ssh gcphk 'sed -n "1,220p" /opt/1panel/www/sites/app.fansoar.com/proxy/root.conf'`
Expected: The current reverse-proxy config is captured so later proxy-only edits can be compared and rolled back.

### Task 2: Add failing backend tests for Codex WebSocket bootstrap failover

**Files:**
- Create: `/Volumes/Data/vscode/CLIProxyAPI-fork/internal/runtime/executor/codex_websockets_failover_test.go`
- Modify: `/Volumes/Data/vscode/CLIProxyAPI-fork/internal/runtime/executor/codex_websockets_executor_test.go`
- Modify: `/Volumes/Data/vscode/CLIProxyAPI-fork/sdk/api/handlers/handlers_stream_bootstrap_test.go`
- Modify: `/Volumes/Data/vscode/CLIProxyAPI-fork/sdk/api/handlers/openai/openai_responses_websocket_test.go`

- [ ] **Step 1: Write the executor-level failing tests for retryable bootstrap failures**

Add tests like:
```go
func TestCodexWebsocketBootstrapFailureIsRetryableOnQuotaStatus(t *testing.T) {}
func TestCodexWebsocketBootstrapFailureIsRetryableOnUnauthorizedStatus(t *testing.T) {}
func TestCodexWebsocketBootstrapFailureStopsRetryAfterFirstPayload(t *testing.T) {}
```

- [ ] **Step 2: Run the executor tests to confirm the new cases fail for missing behavior**

Run: `cd /Volumes/Data/vscode/CLIProxyAPI-fork && go test ./internal/runtime/executor -run 'TestCodexWebsocketBootstrap'`
Expected: FAIL because retry classification helpers and first-byte boundaries do not exist yet.

- [ ] **Step 3: Add handler-level failing tests that prove auth manager retry is reused for Codex WebSocket startup**

Add tests like:
```go
func TestExecuteStreamWithAuthManager_RetriesCodexWebsocketBootstrapBeforeFirstByte(t *testing.T) {}
func TestExecuteStreamWithAuthManager_SelectedAuthCallbackTracksRetriedAuth(t *testing.T) {}
```

- [ ] **Step 4: Run the stream bootstrap handler tests to keep the suite red for the right reason**

Run: `cd /Volumes/Data/vscode/CLIProxyAPI-fork && go test ./sdk/api/handlers -run 'TestExecuteStreamWithAuthManager_(RetriesCodexWebsocketBootstrapBeforeFirstByte|SelectedAuthCallbackTracksRetriedAuth)'`
Expected: FAIL because the current flow does not surface Codex WS startup failures in a retry-friendly way.

- [ ] **Step 5: Add Responses WebSocket failing tests for pinning semantics**

Add tests like:
```go
func TestResponsesWebsocketDoesNotPinFailedBootstrapAuth(t *testing.T) {}
func TestResponsesWebsocketPinsRetriedAuthAfterSuccessfulBootstrap(t *testing.T) {}
```

- [ ] **Step 6: Run the Responses WebSocket tests to verify the pinning cases are red**

Run: `cd /Volumes/Data/vscode/CLIProxyAPI-fork && go test ./sdk/api/handlers/openai -run 'TestResponsesWebsocket(DoesNotPinFailedBootstrapAuth|PinsRetriedAuthAfterSuccessfulBootstrap)'`
Expected: FAIL because the current handler pins the initially selected auth before success.

### Task 3: Implement minimal backend helpers for Codex WebSocket bootstrap error classification

**Files:**
- Create: `/Volumes/Data/vscode/CLIProxyAPI-fork/internal/runtime/executor/codex_websockets_failover.go`
- Modify: `/Volumes/Data/vscode/CLIProxyAPI-fork/internal/runtime/executor/codex_websockets_executor.go`
- Modify: `/Volumes/Data/vscode/CLIProxyAPI-fork/internal/runtime/executor/codex_websockets_failover_test.go`

- [ ] **Step 1: Create the smallest helper surface for bootstrap error classification**

Start with helpers like:
```go
func classifyCodexWebsocketBootstrapFailure(resp *http.Response, payload []byte, err error) (error, bool) {}
func shouldInvalidateCodexSessionBeforeFirstByte(err error) bool {}
```

- [ ] **Step 2: Reuse existing retry semantics instead of inventing a new scheduler**

The helper must return errors that existing code already understands:
```go
statusErr{code: http.StatusTooManyRequests, msg: "..."}
statusErr{code: http.StatusUnauthorized, msg: "..."}
```
and preserve `Retry-After` semantics where possible so `retryAfterFromError()` continues to work.

- [ ] **Step 3: Run the focused executor test file until it turns green**

Run: `cd /Volumes/Data/vscode/CLIProxyAPI-fork && go test ./internal/runtime/executor -run 'TestCodexWebsocketBootstrap'`
Expected: PASS for the new helper-driven bootstrap classification tests.

- [ ] **Step 4: Refactor only if the helper reveals duplicated bootstrap decision logic**

Allowed cleanup:
- extract a tiny helper for handshake status/body parsing
- centralize the “first payload seen” boundary
- keep all changes inside `codex_websockets_*` files

### Task 4: Wire Codex WebSocket executor behavior into the existing auth-manager retry path

**Files:**
- Modify: `/Volumes/Data/vscode/CLIProxyAPI-fork/internal/runtime/executor/codex_websockets_executor.go`
- Modify: `/Volumes/Data/vscode/CLIProxyAPI-fork/internal/runtime/executor/codex_websockets_executor_test.go`
- Modify: `/Volumes/Data/vscode/CLIProxyAPI-fork/sdk/api/handlers/handlers_stream_bootstrap_test.go`

- [ ] **Step 1: Teach the executor to surface retryable startup failures before first byte**

Implement the minimal behavior:
```go
if bootstrapFailed && !sentPayloadToDownstream {
    return nil, retryableStatusErr
}
```
Do not add a second scheduler inside the executor.

- [ ] **Step 2: Preserve the current “no retry after first byte” boundary**

Keep the invariant already used in `handlers.go`:
```go
if sentPayload {
    return terminalErr
}
```
so a partially-started downstream stream is never silently replayed.

- [ ] **Step 3: Re-run the bootstrap handler tests until they pass**

Run: `cd /Volumes/Data/vscode/CLIProxyAPI-fork && go test ./sdk/api/handlers -run 'TestExecuteStreamWithAuthManager_(RetriesCodexWebsocketBootstrapBeforeFirstByte|DoesNotRetryAfterFirstByte|SelectedAuthCallbackTracksRetriedAuth)'`
Expected: PASS, confirming Codex WS now fits the existing bootstrap retry model.

- [ ] **Step 4: Run the broader executor suite that already covers Codex retry helpers**

Run: `cd /Volumes/Data/vscode/CLIProxyAPI-fork && go test ./internal/runtime/executor -run 'Test(ParseCodexRetryAfter|CodexWebsocket|NewProxyAwareWebsocketDialer)'`
Expected: PASS without regressing existing Codex websocket executor tests.

### Task 5: Fix Responses WebSocket auth pinning so failed bootstrap auths are not reused

**Files:**
- Modify: `/Volumes/Data/vscode/CLIProxyAPI-fork/sdk/api/handlers/openai/openai_responses_websocket.go`
- Modify: `/Volumes/Data/vscode/CLIProxyAPI-fork/sdk/api/handlers/openai/openai_responses_websocket_test.go`

- [ ] **Step 1: Keep the selected auth ID separate from the pinned auth ID during request startup**

Use a flow like:
```go
selectedAuthID := ""
// callback sets selectedAuthID
// only assign pinnedAuthID = selectedAuthID after forwardResponsesWebsocket succeeds
```

- [ ] **Step 2: Ensure follow-up turns pin only a successfully bootstrapped websocket-capable auth**

Do not change the existing websocket-capability filter; only delay when pinning becomes final.

- [ ] **Step 3: Re-run the Responses WebSocket handler tests until they pass**

Run: `cd /Volumes/Data/vscode/CLIProxyAPI-fork && go test ./sdk/api/handlers/openai -run 'TestResponsesWebsocket(DoesNotPinFailedBootstrapAuth|PinsRetriedAuthAfterSuccessfulBootstrap|PinsOnlyWebsocketCapableAuth)'`
Expected: PASS for failed-bootstrap and successful-retry pinning behavior.

- [ ] **Step 4: Run the full Responses WebSocket handler test file**

Run: `cd /Volumes/Data/vscode/CLIProxyAPI-fork && go test ./sdk/api/handlers/openai -run 'TestResponsesWebsocket'`
Expected: PASS with no regressions to prewarm, follow-up turn, or websocket-capable auth selection behavior.

### Task 6: Fix CPAM auth-file websocket serialization before any deployment uses the UI

**Files:**
- Create: `/Volumes/Data/vscode/CPAM/src/features/authFiles/prefixProxyEditorJson.ts`
- Modify: `/Volumes/Data/vscode/CPAM/src/features/authFiles/hooks/useAuthFilesPrefixProxyEditor.ts`
- Modify: `/Volumes/Data/vscode/CPAM/src/features/authFiles/components/AuthFilesPrefixProxyEditorModal.tsx`
- Create: `/Volumes/Data/vscode/CPAM/tests/prefixProxyEditorJson.test.ts`

- [ ] **Step 1: Write failing pure tests that capture legacy-read and canonical-write behavior**

Add tests like:
```ts
test('reads legacy websocket and exposes websockets=true', () => {});
test('writes websockets and removes legacy websocket key', () => {});
test('non-codex auth files do not emit websockets', () => {});
```

- [ ] **Step 2: Run the new test file to keep the current mismatch red**

Run: `node --test /Volumes/Data/vscode/CPAM/tests/prefixProxyEditorJson.test.ts`
Expected: FAIL because the current hook still reads and writes `websocket`.

- [ ] **Step 3: Extract the JSON normalization helper and wire the hook through it**

Implement a focused helper surface such as:
```ts
export function normalizePrefixProxyEditorJson(raw: Record<string, unknown>, isCodexFile: boolean): Record<string, unknown> {}
export function buildPrefixProxySavedJson(raw: Record<string, unknown>, state: PrefixProxyEditorState): Record<string, unknown> {}
```

- [ ] **Step 4: Re-run the helper tests until they pass**

Run: `node --test /Volumes/Data/vscode/CPAM/tests/prefixProxyEditorJson.test.ts`
Expected: PASS with canonical `websockets` output and legacy compatibility.

- [ ] **Step 5: Run type-checking on the touched `CPAM` files**

Run: `npm -C /Volumes/Data/vscode/CPAM run type-check`
Expected: PASS, or only unrelated pre-existing issues outside the touched files.

### Task 7: Create local `CPAM Core` deployment assets and copied test-data workflow

**Files:**
- Create: `/Volumes/Data/vscode/CPAM/deployments/local/cpam-core/docker-compose.yml`
- Create: `/Volumes/Data/vscode/CPAM/deployments/local/cpam-core/.env.example`
- Create: `/Volumes/Data/vscode/CPAM/deployments/local/cpam-core/.gitignore`
- Create: `/Volumes/Data/vscode/CPAM/scripts/prepare_cpam_core_testdata.sh`

- [ ] **Step 1: Write the local test-data copy script so it only ever copies into a local fixture directory**

Target behavior:
```bash
bash scripts/prepare_cpam_core_testdata.sh \
  --source-host sg \
  --source-dir /home/ubuntu/cpam-team \
  --dest-dir /Volumes/Data/vscode/CPAM/deployments/local/cpam-core/testdata
```
The script must refuse to sync in the reverse direction.

- [ ] **Step 2: Add the local compose file that mounts copied config/auths into `cpam-core-web` and `cpam-core-backend`**

Use environment variables for:
- backend image
- web image
- copied config path
- copied auths path
- local published ports

- [ ] **Step 3: Run the copy script once against a disposable test destination**

Run: `bash /Volumes/Data/vscode/CPAM/scripts/prepare_cpam_core_testdata.sh --source-host sg --source-dir /home/ubuntu/cpam-team --dest-dir /Volumes/Data/vscode/CPAM/deployments/local/cpam-core/testdata --force`
Expected: Local `config.yaml`, `auths/`, and cert references exist under the testdata directory; remote source remains untouched.

- [ ] **Step 4: Validate the compose file parses before any image build**

Run: `docker compose -f /Volumes/Data/vscode/CPAM/deployments/local/cpam-core/docker-compose.yml config`
Expected: Rendered config prints without YAML or interpolation errors.

### Task 8: Build local images and run local container validation first

**Files:**
- Modify: `/Volumes/Data/vscode/CPAM/deployments/local/cpam-core/docker-compose.yml`
- Modify: `/Volumes/Data/vscode/CPAM/deployments/local/cpam-core/.env.example`
- Modify: `/Volumes/Data/vscode/CPAM/scripts/prepare_cpam_core_testdata.sh`

- [ ] **Step 1: Build the backend fork image locally**

Run: `docker build -t cpam-core-backend:dev /Volumes/Data/vscode/CLIProxyAPI-fork`
Expected: A local backend image is built from the forked workspace.

- [ ] **Step 2: Build the `cpamc-web` image locally**

Run: `docker build -t cpam-core-web:dev /Volumes/Data/vscode/CPAM`
Expected: A local web image is built from the current `CPAM` repo.

- [ ] **Step 3: Start the local `CPAM Core` stack with copied test data**

Run: `docker compose -f /Volumes/Data/vscode/CPAM/deployments/local/cpam-core/docker-compose.yml up -d --build`
Expected: `cpam-core-web` and `cpam-core-backend` start with mounted copied data, not live `sg` data.

- [ ] **Step 4: Probe basic health and management endpoints locally**

Run:
```bash
curl -i http://127.0.0.1:28092/api/health
curl -i http://127.0.0.1:28092/v0/management/api-user-management/users
curl -i http://127.0.0.1:28092/v1/models -H 'Authorization: Bearer <local-test-api-key>'
```
Expected: Health, management API, and model listing all work without bypassing the web layer.

- [ ] **Step 5: Run the backend Go tests as the deterministic failover proof before trusting live copied auths**

Run:
```bash
cd /Volumes/Data/vscode/CLIProxyAPI-fork
go test ./internal/runtime/executor ./sdk/api/handlers ./sdk/api/handlers/openai
```
Expected: PASS, providing deterministic proof for bootstrap failover and pinning behavior even if local copied auths do not naturally hit quota on demand.

- [ ] **Step 6: Stop and remove the local stack after validation**

Run: `docker compose -f /Volumes/Data/vscode/CPAM/deployments/local/cpam-core/docker-compose.yml down -v`
Expected: Local validation leaves no running test containers behind.

### Task 9: Prepare rollback-safe `sg` deployment assets and `gcphk` proxy-only cutover

**Files:**
- Create: `/Volumes/Data/vscode/CPAM/deployments/sg/cpam-core/docker-compose.yml`
- Create: `/Volumes/Data/vscode/CPAM/deployments/sg/cpam-core/.env.example`
- Create: `/Volumes/Data/vscode/CPAM/deployments/sg/cpam-core/README_CN.md`
- Create: `/Volumes/Data/vscode/CPAM/scripts/deploy_sg_cpam_core.sh`

- [ ] **Step 1: Define the new parallel `sg` runtime in its own deployment folder**

The compose file must mount only `/home/ubuntu/cpam-core/...`, not `/home/ubuntu/cpam-team/...`.

- [ ] **Step 2: Make the deploy script back up both runtime files and the currently good target before switching anything**

Minimum backups:
```bash
/home/ubuntu/cpam-team/config.yaml
/home/ubuntu/cpam-team/auths/
/opt/1panel/www/sites/app.fansoar.com/proxy/root.conf
```
and the new `cpam-core` files before any overwrite.

- [ ] **Step 3: Validate the `sg` deployment assets with a dry run**

Run: `bash /Volumes/Data/vscode/CPAM/scripts/deploy_sg_cpam_core.sh --host sg --remote-dir /home/ubuntu/cpam-core --dry-run`
Expected: The script prints copy/build/restart actions without changing the remote host.

- [ ] **Step 4: Document the `gcphk` proxy-only target change and rollback target in the README**

The README must include:
- temporary validation upstream
- final proxy target
- one-command rollback back to the old upstream

### Task 10: Final verification pass before any execution handoff

**Files:**
- Modify: `/Volumes/Data/vscode/CPAM/docs/superpowers/plans/2026-03-21-cpam-core-backend-fork.md`
- Modify: `/Volumes/Data/vscode/CPAM/deployments/sg/cpam-core/README_CN.md`

- [ ] **Step 1: Re-run the targeted backend tests after the final refactor**

Run:
```bash
cd /Volumes/Data/vscode/CLIProxyAPI-fork
go test ./internal/runtime/executor -run 'TestCodexWebsocket'
go test ./sdk/api/handlers -run 'TestExecuteStreamWithAuthManager'
go test ./sdk/api/handlers/openai -run 'TestResponsesWebsocket'
```
Expected: PASS across executor, bootstrap retry, and Responses WS pinning coverage.

- [ ] **Step 2: Re-run the `CPAM` test and type-check commands**

Run:
```bash
node --test /Volumes/Data/vscode/CPAM/tests/prefixProxyEditorJson.test.ts
npm -C /Volumes/Data/vscode/CPAM run type-check
```
Expected: PASS for the new serialization helper and no type regressions in touched files.

- [ ] **Step 3: Update the plan with any command adjustments discovered during dry runs**

Only adjust paths, ports, or exact command flags. Do not expand scope at this stage.

- [ ] **Step 4: Commit the backend and `CPAM` changes separately after verification**

Run:
```bash
git -C /Volumes/Data/vscode/CLIProxyAPI-fork add internal/runtime/executor sdk/api/handlers
git -C /Volumes/Data/vscode/CLIProxyAPI-fork commit -m "fix: add codex websocket bootstrap failover"

git -C /Volumes/Data/vscode/CPAM add src/features/authFiles tests deployments scripts docs/superpowers/plans/2026-03-21-cpam-core-backend-fork.md
git -C /Volumes/Data/vscode/CPAM commit -m "feat: prepare cpam core deployment and websocket auth normalization"
```
Expected: Two reviewable commits, one per repo, after tests are green.

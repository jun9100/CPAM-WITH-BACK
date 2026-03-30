# Responses WebSocket Policy Proxy Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add `/v1/responses` WebSocket support inside `cpamc-web` while preserving API user policy enforcement, usage accounting, and the existing HTTP proxy behavior.

**Architecture:** Keep OpenResty unchanged and extend the existing Node `http.Server` in `cpamc-web` with a dedicated `/v1/responses` upgrade path. Reuse the existing API-key, policy, model-filter, and usage-recording logic by extracting WebSocket-specific helpers into a focused runtime module that `server.mjs` wires into the current request flow.

**Tech Stack:** Node.js ESM, `node:test`, Docker, existing `cpamc-web` runtime logic in `docker/server.mjs`, small server-side WebSocket runtime dependency if needed.

---

### Task 1: Lock the current runtime baseline and prepare backup points

**Files:**
- Modify: `/Volumes/Data/vscode/CPAM/docs/superpowers/specs/2026-03-21-responses-websocket-policy-proxy-design.md`
- Create: `/Volumes/Data/vscode/CPAM/docs/superpowers/plans/2026-03-21-responses-websocket-policy-proxy.md`

- [ ] **Step 1: Record the current local worktree state**

Run: `git -C /Volumes/Data/vscode/CPAM status --short`
Expected: Existing unrelated edits are visible and left untouched.

- [ ] **Step 2: Record the current local container/image baseline**

Run: `docker images --format 'table {{.Repository}}\t{{.Tag}}\t{{.ID}}\t{{.CreatedSince}}' | rg 'cpam|cpa|codex' || true`
Expected: The current local image IDs are visible so a backup tag can be created before local container testing.

- [ ] **Step 3: Record the current `gcphk` runtime baseline without changing it**

Run: `ssh gcphk 'docker ps --format "table {{.Names}}\t{{.Image}}\t{{.ID}}\t{{.Status}}"'`
Expected: The currently running `cpamc-web` container and image are visible for later backup and rollback.

- [ ] **Step 4: Record the current `gcphk` deploy inputs**

Run: `ssh gcphk 'ls -l /home/gcp/cpam-gcphk-clean /home/gcp/cpam-gcphk-clean/docker /home/gcp/cpam-gcphk-clean/dist'`
Expected: The remote deployment directory is confirmed before any publish step.

### Task 2: Add failing tests for WebSocket policy parsing and accounting

**Files:**
- Create: `/Volumes/Data/vscode/CPAM/tests/responsesWebSocketProxy.test.mjs`
- Create: `/Volumes/Data/vscode/CPAM/docker/responses-websocket-proxy.mjs`

- [ ] **Step 1: Write the first failing tests for route and handshake gating**

Add tests that describe:
```js
test('only exact /v1/responses websocket upgrades are handled', () => {});
test('disabled api keys are rejected before websocket upgrade', async () => {});
test('expired api keys are rejected before websocket upgrade', async () => {});
test('quota-exhausted api keys are rejected before websocket upgrade', async () => {});
```

- [ ] **Step 2: Run the new test file to verify it fails for missing exports or missing behavior**

Run: `node --test /Volumes/Data/vscode/CPAM/tests/responsesWebSocketProxy.test.mjs`
Expected: FAIL because the new helper module or exported behaviors do not exist yet.

- [ ] **Step 3: Extend the failing tests for message-level policy enforcement**

Add tests that describe:
```js
test('response.create messages with disallowed models are rejected', async () => {});
test('messages missing required model context fail closed', async () => {});
```

- [ ] **Step 4: Run the same test file again to confirm the failures are still the expected red state**

Run: `node --test /Volumes/Data/vscode/CPAM/tests/responsesWebSocketProxy.test.mjs`
Expected: FAIL with missing implementation or expected assertion failures, not syntax errors.

- [ ] **Step 5: Add the failing usage-accounting tests**

Add tests that describe:
```js
test('terminal upstream events produce a usage event with tokens and model', () => {});
test('streams without usable usage data still record a failed request event', () => {});
```

- [ ] **Step 6: Re-run the test file and keep the red output for the implementation step**

Run: `node --test /Volumes/Data/vscode/CPAM/tests/responsesWebSocketProxy.test.mjs`
Expected: FAIL with the new usage-accounting expectations.

### Task 3: Implement the minimal helper module to make the unit tests pass

**Files:**
- Modify: `/Volumes/Data/vscode/CPAM/docker/responses-websocket-proxy.mjs`
- Modify: `/Volumes/Data/vscode/CPAM/tests/responsesWebSocketProxy.test.mjs`

- [ ] **Step 1: Add the minimal exports required by the failing tests**

Start with small helpers such as:
```js
export const isResponsesWebSocketUpgrade = (req) => { /* exact-path + upgrade check */ };
export const evaluateHandshakePolicy = async (ctx) => { /* reuse existing policy checks */ };
export const evaluateClientWebSocketMessage = async (ctx) => { /* model + quota */ };
export const extractUsageEventFromUpstreamMessage = (ctx) => { /* terminal usage */ };
```

- [ ] **Step 2: Reuse existing policy logic instead of duplicating policy rules**

Pull in or receive as parameters the existing behaviors from `server.mjs`:
```js
extractApiKeyFromHeaders
getApiUserPolicyByApiKey
getAllowedModelsForApiKey
checkApiUserRuntimePolicy
recordUsageEvent
```

- [ ] **Step 3: Run the targeted test file until it turns green**

Run: `node --test /Volumes/Data/vscode/CPAM/tests/responsesWebSocketProxy.test.mjs`
Expected: PASS for the new helper tests.

- [ ] **Step 4: Refactor only if the green tests reveal duplication or unreadable branches**

Keep the public helper surface small and avoid adding support for `/v1/ws`.

### Task 4: Wire WebSocket upgrade handling into the existing server without regressing HTTP

**Files:**
- Modify: `/Volumes/Data/vscode/CPAM/docker/server.mjs`
- Modify: `/Volumes/Data/vscode/CPAM/docker/responses-websocket-proxy.mjs`
- Modify: `/Volumes/Data/vscode/CPAM/Dockerfile`
- Modify: `/Volumes/Data/vscode/CPAM/package.json`
- Modify: `/Volumes/Data/vscode/CPAM/package-lock.json`

- [ ] **Step 1: Add the failing integration test that proves HTTP behavior stays unchanged**

If the helper unit tests are not enough, extend the test file or add:
`/Volumes/Data/vscode/CPAM/tests/responsesWebSocketServer.test.mjs`

with expectations like:
```js
test('plain HTTP /v1/responses still uses the existing fetch proxy path', async () => {});
test('non-upgrade /v1/responses requests still return existing HTTP responses', async () => {});
```

- [ ] **Step 2: Run the integration-focused test and confirm it fails before server wiring changes**

Run: `node --test /Volumes/Data/vscode/CPAM/tests/responsesWebSocket*.test.mjs`
Expected: FAIL because `server.mjs` does not yet install an `upgrade` handler.

- [ ] **Step 3: Add the runtime WebSocket dependency in the smallest possible way**

Update runtime inputs so local and container execution can import the chosen server-side WebSocket library.

- [ ] **Step 4: Wire `server.on('upgrade', ...)` for exact path `/v1/responses`**

Implementation requirements:
```js
if (!isResponsesWebSocketUpgrade(req)) {
  socket.destroy();
  return;
}
```
Then delegate to `handleResponsesWebSocketUpgrade(...)` so the HTTP request handler remains readable.

- [ ] **Step 5: Keep the existing HTTP request flow unchanged**

Do not replace or rewrite the current `createServer(async (req, res) => { ... })` behavior for standard HTTP requests.

- [ ] **Step 6: Re-run the WebSocket-focused tests until they pass**

Run: `node --test /Volumes/Data/vscode/CPAM/tests/responsesWebSocket*.test.mjs`
Expected: PASS for both helper and server-wiring coverage.

### Task 5: Run the full lightweight test suite and do the minimum refactor

**Files:**
- Modify: `/Volumes/Data/vscode/CPAM/docker/server.mjs`
- Modify: `/Volumes/Data/vscode/CPAM/docker/responses-websocket-proxy.mjs`
- Modify: `/Volumes/Data/vscode/CPAM/tests/responsesWebSocketProxy.test.mjs`
- Modify: `/Volumes/Data/vscode/CPAM/tests/responsesWebSocketServer.test.mjs`

- [ ] **Step 1: Run the existing lightweight tests plus the new WebSocket tests**

Run: `node --test /Volumes/Data/vscode/CPAM/tests/*.test.ts /Volumes/Data/vscode/CPAM/tests/*.test.mjs`
Expected: PASS with zero failing tests.

- [ ] **Step 2: Run lint or type-oriented checks only if the touched files are covered by them**

Run: `npm -C /Volumes/Data/vscode/CPAM run lint`
Expected: PASS, or a precise list of unrelated pre-existing issues if lint is not clean today.

- [ ] **Step 3: Perform the smallest refactor needed after green**

Allowed refactors:
- rename unclear helper functions
- extract repeated socket-close handling
- normalize repeated JSON event parsing

- [ ] **Step 4: Re-run the same test command after refactor**

Run: `node --test /Volumes/Data/vscode/CPAM/tests/*.test.ts /Volumes/Data/vscode/CPAM/tests/*.test.mjs`
Expected: PASS again after cleanup.

### Task 6: Build a local image backup and verify the new behavior in a local container

**Files:**
- Modify: `/Volumes/Data/vscode/CPAM/Dockerfile`
- Modify: `/Volumes/Data/vscode/CPAM/docker-compose.yml`
- Modify: `/Volumes/Data/vscode/CPAM/scripts/deploy_gcphk_preserve_env.sh`

- [ ] **Step 1: Tag the current local image as a backup before replacing it**

Run: `docker image tag <current-image-id> cpamc-web:backup-pre-ws-20260321`
Expected: `cpamc-web:backup-pre-ws-20260321` exists locally as the rollback image for local testing.

- [ ] **Step 2: Build the new local image**

Run: `docker build -t cpamc-web:ws-policy-test /Volumes/Data/vscode/CPAM`
Expected: Docker build finishes successfully and the image contains the new runtime module and dependencies.

- [ ] **Step 3: Start a local container wired to a controllable backend**

Run the local compose flow or equivalent one-container test harness so:
- `cpamc-web` can reach a backend
- test API-user config is mounted
- runtime usage store is writable

- [ ] **Step 4: Probe HTTP compatibility locally**

Run probes equivalent to:
```bash
curl -i http://127.0.0.1:<port>/api/health
curl -i http://127.0.0.1:<port>/v1/models
curl -i -X POST http://127.0.0.1:<port>/v1/responses -d '{"model":"gpt-5.4","input":"ping"}'
```
Expected: Existing HTTP behaviors remain unchanged.

- [ ] **Step 5: Probe WebSocket allow and deny cases locally**

Verify:
- allowed key + allowed model upgrades and completes
- disabled key is rejected
- expired key is rejected
- quota-exhausted key is rejected
- disallowed model is rejected

- [ ] **Step 6: Verify usage persistence locally**

Check the runtime usage store or DB after a successful socket request.
Expected: a new usage event exists with request count and token count.

### Task 7: Back up `gcphk` before any remote update

**Files:**
- Modify: `/Volumes/Data/vscode/CPAM/scripts/deploy_gcphk_preserve_env.sh`
- Create: `/Volumes/Data/vscode/CPAM/docs/superpowers/plans/2026-03-21-responses-websocket-policy-proxy.md`

- [ ] **Step 1: Back up the current remote image identity**

Run: `ssh gcphk 'docker inspect -f "{{.Image}}" cpma-codex && docker image ls --digests | sed -n "1,40p"'`
Expected: The exact pre-change image reference is captured.

- [ ] **Step 2: Back up the current remote deploy-safe files**

Run:
```bash
ssh gcphk 'ts=$(date -u +%Y%m%dT%H%M%SZ); \
mkdir -p /home/gcp/backups/cpamc-web-$ts && \
cp /home/gcp/cpam-gcphk-clean/Dockerfile /home/gcp/backups/cpamc-web-$ts/ && \
cp /home/gcp/cpam-gcphk-clean/docker-compose.yml /home/gcp/backups/cpamc-web-$ts/ && \
cp /home/gcp/cpam-gcphk-clean/docker/server.mjs /home/gcp/backups/cpamc-web-$ts/'`
```
Expected: A timestamped remote backup directory exists before deployment.

- [ ] **Step 3: Tag or otherwise preserve the current correct remote image for rollback**

Run a remote `docker image tag` command against the currently running image ID.
Expected: A named rollback image exists before the new container is started.

### Task 8: Deploy only after local verification, then validate and keep rollback ready

**Files:**
- Modify: `/Volumes/Data/vscode/CPAM/scripts/deploy_gcphk_preserve_env.sh`
- Modify: `/Volumes/Data/vscode/CPAM/docs/superpowers/plans/2026-03-21-responses-websocket-policy-proxy.md`

- [ ] **Step 1: Publish only after the local container checks are green**

Run: `npm -C /Volumes/Data/vscode/CPAM run deploy:gcphk`
Expected: Only `cpamc-web` is rebuilt and restarted on `gcphk`.

- [ ] **Step 2: Run the production smoke tests immediately**

Run probes equivalent to:
```bash
curl -i https://app.fansoar.com/api/health
curl -i https://app.fansoar.com/v0/management/api-user-management/users
curl -i -X POST https://app.fansoar.com/v1/responses -d '{"model":"gpt-5.4","input":"ping"}'
curl -i --http1.1 -H 'Connection: Upgrade' -H 'Upgrade: websocket' https://app.fansoar.com/v1/responses
```
Expected:
- management API still reaches `cpamc-web`
- HTTP `/v1/responses` still behaves as before
- WebSocket `/v1/responses` is reachable through `cpamc-web`

- [ ] **Step 3: Run at least one policy-deny smoke test in production**

Expected: a disabled, expired, over-quota, or disallowed-model case is rejected by `cpamc-web`, proving the policy path still owns the request.

- [ ] **Step 4: Roll back immediately if any critical probe fails**

Rollback must restore:
- the previous remote image
- the previous `cpamc-web` container
- the preserved deployment inputs if the image rollback alone is insufficient

- [ ] **Step 5: Record the final rollback command used for this rollout**

Add the exact working rollback command to the task notes before calling the rollout complete.

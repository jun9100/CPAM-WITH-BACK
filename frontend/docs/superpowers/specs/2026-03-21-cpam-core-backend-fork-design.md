# CPAM Core Backend Fork Design

**Date:** 2026-03-21

## Project Name

- Product name: `CPAM Core`
- Suggested deploy slug: `cpam-core`

Recommended runtime naming:
- SG deploy dir: `/home/ubuntu/cpam-core`
- Web container: `cpam-core-web`
- Backend container: `cpam-core-backend`
- Existing services remain untouched during validation and rollout

## Background

The current production path mixes three concerns:

1. `sg` hosts the root CPAM / upstream Codex accounts
2. `gcphk` currently adds acceleration plus API policy control
3. local Codex clients want better behavior on Responses traffic, especially WebSocket-related flows

This has created two different classes of problems:

- The current `gcphk` `cpamc-web` middle layer proxies `/v1/*` through plain HTTP fetch and does not support WebSocket upgrade handling
- Upstream `CLIProxyAPI` still has a Codex WebSocket account/session failover limitation discussed in issue `#2230`

Fixing only `cpamc-web` is not enough. The WebSocket failover behavior that matters lives in the backend runtime.

## Goals

- Fork and self-maintain the `CLIProxyAPI` backend so we can implement a Codex WebSocket failover workaround before upstream fixes it
- Keep using our modified `cpamc-web` as the management and policy layer
- Move the single source of control to `sg`
- Reduce `gcphk` to pure 1Panel/OpenResty acceleration and reverse proxy
- Preserve API user management, model allowlists, usage accounting, and quota enforcement
- Avoid changing the user's current local Codex configuration during design and rollout preparation
- Roll out through a new parallel deployment instead of replacing the existing working service in place

## Non-Goals

- Do not attempt perfect seamless upstream WebSocket hot migration in v1
- Do not rewrite the whole backend routing architecture in v1
- Do not solve every provider; focus on Codex only
- Do not keep policy enforcement on `gcphk`
- Do not let any direct route bypass API user management
- Do not mutate existing `cpam-team` files in place during early testing

## Recommended Approach

Use a new parallel stack on `sg` named `CPAM Core`.

Runtime layout:

1. `cpam-core-web`
   - our modified `cpamc-web`
   - remains responsible for management UI, API user management, runtime policy enforcement, model filtering, and usage accounting
2. `cpam-core-backend`
   - our fork of `CLIProxyAPI`
   - responsible for upstream Codex auth selection and WebSocket failover workaround
3. `gcphk`
   - no CPAM containers
   - only HTTPS termination, reverse proxy, and mainland acceleration

This keeps all policy and backend intelligence on `sg`, while removing the current `gcphk` middle-runtime limitation.

## Architecture

### Target Request Path

1. local client
2. `gcphk` OpenResty
3. `sg` `cpam-core-web`
4. `sg` `cpam-core-backend`
5. upstream Codex accounts

### Responsibility Split

`cpam-core-web`:
- API key extraction
- API user policy enforcement
- model allowlist checks
- quota checks before request start
- management UI / management API
- usage event persistence and reporting

`cpam-core-backend`:
- Codex auth pool management
- upstream WebSocket session creation
- failover selection when a chosen auth becomes unusable
- bounded retry for safe request-start failures

`gcphk`:
- reverse proxy only
- no policy enforcement logic
- no CPAM runtime state

## Codex WebSocket Strategy

### Problem Definition

The upstream limitation is not just "WebSocket unsupported through a proxy". The deeper problem is that Codex WebSocket handling can become effectively pinned to one upstream auth/session, and that auth may later hit quota, rate limit, or auth failure without the backend recovering to another usable account within the same practical request path.

### v1 Fix Strategy

Implement a backend-side workaround in our `CLIProxyAPI` fork:

- do not treat a failed WebSocket establishment or early unusable session as terminal for the whole request when other auths are still available
- detect safe-to-retry failures such as:
  - quota exceeded
  - rate limit
  - auth invalid / disabled / expired
  - upstream session establish failure
- mark the current auth unavailable for that request attempt
- pick the next eligible auth
- rebuild the upstream WebSocket
- perform one bounded retry for the affected request start

### Explicit v1 Boundary

v1 is a reliable workaround, not a perfect live session migration system.

That means:

- request-start failover is in scope
- safe reconstruction of an upstream session is in scope
- blind replay after unknown mid-stream mutation is out of scope
- if the backend cannot prove the request is safe to retry, it must fail closed

## Request Flow

### Normal Path

1. client sends request
2. `cpam-core-web` authenticates API user and checks policy
3. allowed request is forwarded to `cpam-core-backend`
4. backend selects a Codex auth and creates upstream session
5. upstream returns normal result
6. usage is recorded through the existing policy/usage path

### Failover Path

1. client sends request
2. `cpam-core-web` passes policy checks
3. backend selects auth A
4. auth A fails during safe startup phase with identifiable retryable error
5. backend marks auth A as unavailable for the current request
6. backend selects auth B
7. backend rebuilds upstream WebSocket
8. backend retries once in a bounded, controlled way
9. success returns normal result; exhaustion returns deterministic failure

### Fail-Closed Rule

If the backend cannot determine that the request is still in a safe-to-replay state, it must return failure rather than attempt a risky replay.

## Data Boundaries

`cpam-team` remains the source of existing useful account material, but `CPAM Core` must not write back into it directly during testing.

Recommended setup:

1. copy `/home/ubuntu/cpam-team/auths` into `/home/ubuntu/cpam-core/auths`
2. copy `/home/ubuntu/cpam-team/config.yaml` into `/home/ubuntu/cpam-core/config.yaml`
3. give `CPAM Core` its own:
   - logs
   - runtime files
   - certificates / references
   - compose config

Benefits:

- old service remains a rollback baseline
- new service can safely change `websockets`, routing, retry behavior, and policy config
- validation does not contaminate the current working deployment

## Deployment Boundaries

### Local First

Before touching `sg`, build and run the full stack locally:

- `cpam-core-web`
- forked `cpam-core-backend`
- copied test auth/config data

Local validation must prove:

- HTTP paths still work
- WebSocket path works
- API user management still enforces policy
- Codex request startup can fail over to another auth when the first one is exhausted or invalid
- usage accounting still records correctly

### SG Rollout

Rollout must be additive:

- create a new `cpam-core` deployment directory
- start new containers with independent names and ports
- keep old `cpam-team` / `cpam-codex` stack running
- validate through a temporary upstream target before changing public proxy routes

### GCPHK Simplification

After `CPAM Core` is validated:

- remove CPAM runtime responsibilities from `gcphk`
- keep only 1Panel/OpenResty reverse proxy behavior
- ensure every public route still terminates at `cpam-core-web`, never directly at the backend

## Acceptance Criteria

The design is only considered complete when all of the following are true:

- `CLIProxyAPI` is forked and can be built under our control
- local container validation reproduces and then fixes the safe-start Codex WebSocket failover problem
- `cpam-core-web` still preserves API user management and runtime policy enforcement
- `cpam-core-backend` performs bounded retry / auth rotation for retryable Codex WebSocket startup failures
- copied `cpam-team` data is used for testing; original data stays untouched
- `sg` rollout is parallel and rollback-safe
- `gcphk` is reduced to reverse proxy / acceleration only
- no route allows users to bypass API user management

## Major Risks

### 1. Fork Maintenance Cost

This approach creates a long-term merge burden against upstream `CLIProxyAPI`.

### 2. Retry Semantics

Some WebSocket failures are safely retryable; some are not. Misclassifying them can create duplicate execution or inconsistent behavior.

### 3. Policy Drift

If backend failover logic and web-layer policy accounting diverge, quota or usage records may become inaccurate.

### 4. Deployment Drift

If `cpam-core` and legacy services share files, rollout and rollback will become fragile. Data copying and isolation are required.

### 5. Proxy Bypass

Once `gcphk` becomes proxy-only, route hygiene matters even more. Direct backend exposure would bypass policy enforcement.

## Recommendation

Proceed with `CPAM Core` as a new parallel project:

1. fork backend
2. design the Codex WebSocket failover workaround in the backend
3. test locally with copied data
4. deploy in parallel on `sg`
5. cut `gcphk` down to pure reverse proxy after validation

This is the smallest architecture that gives us direct control over the actual failing layer while keeping rollback simple.

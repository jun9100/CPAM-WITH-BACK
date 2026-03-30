# Responses WebSocket Policy Proxy Design

**Date:** 2026-03-21

## Goal

Enable WebSocket support for `POST /v1/responses` clients through `cpamc-web` without allowing API user management policies to be bypassed.

## Background

`cpamc-web` currently proxies `/v0/management/*` and `/v1/*` over plain HTTP fetch. That preserves custom API user enforcement for normal HTTP traffic, but it cannot proxy WebSocket upgrade requests. A previous reverse-proxy-only workaround proved that direct WebSocket bypass would skip `cpamc-web` runtime checks and usage accounting, which is not acceptable for production.

## Scope

In scope:
- Support WebSocket upgrade for exact path `/v1/responses`
- Keep existing HTTP `/v1/responses` behavior unchanged
- Preserve API user policy enforcement for WebSocket traffic
- Preserve usage accounting for WebSocket traffic
- Validate in a local container first
- Back up the current `gcphk` deployment before any remote update

Out of scope:
- Support `/v1/ws`
- Accept a partial implementation that only authenticates the socket but skips policy checks
- Modify OpenResty to bypass `cpamc-web`

## Requirements

The implementation must preserve all of the following for WebSocket-based Responses API requests:
- Disabled API key blocking
- Expired API key blocking
- Quota checks before new generation requests start
- Allowed-model enforcement
- Usage event persistence to the existing runtime and DB-backed stores

The implementation must fail closed. If `cpamc-web` cannot parse the WebSocket request well enough to enforce the required policy, it must reject the request instead of forwarding it unchecked.

## Recommended Approach

Implement `/v1/responses` WebSocket handling inside `cpamc-web` itself.

At a high level:
- Keep OpenResty unchanged so traffic continues to flow through `cpamc-web`
- Extend the existing Node HTTP server with an `upgrade` handler for exact path `/v1/responses`
- Reuse the existing API key extraction and policy loading logic before the connection is upgraded
- Proxy WebSocket messages at the application layer instead of tunneling bytes blindly
- Inspect client messages to enforce model allowlists and per-request quota checks
- Inspect upstream messages to extract usage and persist events through the existing usage recording path

This is the only approach that satisfies both WebSocket support and policy preservation.

## Request Flow

### 1. Handshake

For `Upgrade: websocket` requests targeting `/v1/responses`:
- Reject if `BACKEND_BASE_URL` is missing
- Extract API key from the existing header parsing logic
- Load the matching API user policy
- Reject disabled or expired keys
- Run quota pre-checks before upgrading the connection

Any failure returns an HTTP error response and never upgrades the socket.

### 2. Client-to-upstream messages

After upgrade:
- `cpamc-web` maintains one downstream WebSocket and one upstream WebSocket
- It parses client text frames as JSON
- It only forwards messages that can be validated against the required policy
- For request-start messages such as `response.create`, it extracts the requested model and enforces the allowed-model policy
- Before forwarding a generation-start message, it reruns quota checks so a long-lived socket cannot bypass limits after the initial handshake

### 3. Upstream-to-client messages

`cpamc-web` parses upstream text frames and watches for terminal usage-bearing events:
- Extract success or failure outcome
- Extract the effective model when available
- Extract token usage when available
- Persist the event through the existing `recordUsageEvent` path so runtime, disk, and DB usage stores stay aligned

If the stream ends without usable usage information, the system still records at least one failed request event rather than silently losing accounting.

## Code Structure

Primary changes belong in:
- `docker/server.mjs`

Recommended extraction for testability:
- Add a focused helper module under `docker/` for WebSocket route detection, message parsing, policy decisions, and usage extraction
- Keep `server.mjs` responsible for wiring the HTTP server and delegating to the helper

This keeps the new behavior testable without having to import the entire server process in every unit test.

## Testing Strategy

Follow TDD:
- Write failing tests first
- Verify they fail for the expected reason
- Implement the smallest behavior needed to pass
- Refactor after green

Test coverage must include:
- Exact-path upgrade detection
- Handshake rejection for disabled keys
- Handshake rejection for expired keys
- Handshake rejection for exhausted quota
- Model allowlist rejection for WebSocket generation messages
- Usage extraction from upstream terminal events
- Fail-closed behavior when required policy fields cannot be parsed

Local container validation must prove:
- HTTP `/v1/responses` remains unchanged
- WebSocket `/v1/responses` upgrades successfully for allowed requests
- Policy-denied requests are rejected
- Usage events are persisted for allowed requests

## Rollout And Rollback

Rollout order:
1. Implement and verify locally
2. Build and test a local container image
3. Back up the current `gcphk` image and deployment inputs
4. Update only the `cpamc-web` container on `gcphk`
5. Run production smoke tests immediately

Rollback triggers:
- WebSocket still unavailable
- HTTP runtime regression
- Management API regression
- API user policy bypass
- Usage accounting regression

Rollback target:
- The currently healthy pre-change `cpamc-web` image and container configuration

## Acceptance Criteria

The work is complete only if all of the following are true:
- `app.fansoar.com/v1/responses` supports WebSocket upgrade through `cpamc-web`
- API user policy enforcement still applies to that traffic
- Usage accounting still works for that traffic
- Local container validation passes before any remote change
- `gcphk` is backed up before deployment
- Remote deployment can be rolled back immediately to the known-good version

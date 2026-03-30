import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';

const helperModuleUrl = new URL('../docker/responses-websocket-proxy.mjs', import.meta.url);

const loadProxyHelpers = async () => import(helperModuleUrl);
const callHelper = async (name, ...args) => {
  const helpers = await loadProxyHelpers();
  if (typeof helpers[name] !== 'function') {
    throw new Error(`missing helper: ${name}`);
  }
  return helpers[name](...args);
};

test('only GET /v1/responses with Upgrade: websocket is treated as a websocket route', async () => {
  assert.equal(
    await callHelper('isResponsesWebSocketRoute', {
      method: 'GET',
      pathname: '/v1/responses',
      headers: { upgrade: 'websocket' },
    }),
    true
  );
  assert.equal(
    await callHelper('isResponsesWebSocketRoute', {
      method: 'POST',
      pathname: '/v1/responses',
      headers: { upgrade: 'websocket' },
    }),
    false
  );
  assert.equal(
    await callHelper('isResponsesWebSocketRoute', {
      method: 'GET',
      pathname: '/v1/responses/ws',
      headers: { upgrade: 'websocket' },
    }),
    false
  );
  assert.equal(
    await callHelper('isResponsesWebSocketRoute', {
      method: 'GET',
      pathname: '/v1/responses',
      headers: { upgrade: 'h2c' },
    }),
    false
  );
});

test('absolute-form websocket request targets are normalized to backend-relative path and query', async () => {
  assert.equal(
    await callHelper('normalizeResponsesWebSocketRequestTarget', 'http://evil.example/v1/responses?trace=1', '/v1/responses'),
    '/v1/responses?trace=1'
  );
  assert.equal(
    await callHelper('normalizeResponsesWebSocketRequestTarget', '/v1/responses?trace=2', '/v1/responses'),
    '/v1/responses?trace=2'
  );
});

test('unmanaged api keys are rejected before websocket upgrade when runtime access requires managed users', async () => {
  const result = await callHelper('evaluateResponsesHandshake', {
    apiKey: 'sk-unmanaged',
    pathname: '/v1/responses',
    method: 'GET',
    policy: null,
    allowedModels: null,
    requireManagedApiKey: true,
  });

  assert.equal(result.allowUpgrade, false);
  assert.equal(result.statusCode, 403);
  assert.equal(result.payload.error, 'api_key_unmanaged');
});

test('disabled api keys are rejected before websocket upgrade', async () => {
  const result = await callHelper('evaluateResponsesHandshake', {
    apiKey: 'sk-disabled',
    pathname: '/v1/responses',
    method: 'GET',
    policy: { enabled: false },
    allowedModels: new Set(['gpt-4o']),
    runtimePolicyResult: { blocked: true, statusCode: 403, payload: { error: 'api_key_disabled' } },
  });

  assert.equal(result.allowUpgrade, false);
  assert.equal(result.statusCode, 403);
});

test('expired api keys are rejected before websocket upgrade', async () => {
  const result = await callHelper('evaluateResponsesHandshake', {
    apiKey: 'sk-expired',
    pathname: '/v1/responses',
    method: 'GET',
    policy: { enabled: true, expiresAt: '2020-01-01T00:00:00.000Z' },
    allowedModels: new Set(['gpt-4o']),
    runtimePolicyResult: { blocked: true, statusCode: 403, payload: { error: 'api_key_expired' } },
  });

  assert.equal(result.allowUpgrade, false);
  assert.equal(result.statusCode, 403);
});

test('quota-blocked api keys are rejected before websocket upgrade', async () => {
  const result = await callHelper('evaluateResponsesHandshake', {
    apiKey: 'sk-quota',
    pathname: '/v1/responses',
    method: 'GET',
    policy: { enabled: true },
    allowedModels: new Set(['gpt-4o']),
    runtimePolicyResult: { blocked: true, statusCode: 429, payload: { error: 'quota_exceeded' } },
  });

  assert.equal(result.allowUpgrade, false);
  assert.equal(result.statusCode, 429);
});

test('handshake policy failures return an HTTP error response and never dial upstream', async () => {
  const socket = {
    written: '',
    destroyed: false,
    write(chunk) {
      this.written += String(chunk);
    },
    destroy() {
      this.destroyed = true;
    },
  };

  const result = await callHelper('handleResponsesWebSocketUpgrade', {
    req: {
      method: 'GET',
      url: '/v1/responses',
      headers: { authorization: 'Bearer sk-bad', upgrade: 'websocket' },
    },
    socket,
    head: Buffer.alloc(0),
    backendBaseUrl: 'http://127.0.0.1:8317',
    runtimeApiPrefix: '/v1',
    extractApiKeyFromHeaders: () => 'sk-bad',
    getApiUserPolicyByApiKey: () => ({ enabled: false }),
    getAllowedModelsForApiKey: () => new Set(['gpt-4o']),
    checkApiUserRuntimePolicy: async () => ({ blocked: true, statusCode: 403, payload: { error: 'api_key_disabled' } }),
  });

  assert.equal(result.blocked, true);
  assert.equal(result.statusCode, 403);
  assert.match(socket.written, /HTTP\/1\.1 403 Forbidden/);
  assert.equal(socket.destroyed, true);
});

test('response.create rejects a model outside the api-user allowlist', async () => {
  const result = await callHelper('validateClientFrameBeforeUpstream', {
    frame: { type: 'response.create', model: 'gpt-forbidden' },
    session: { apiKey: 'sk-test', allowedModels: new Set(['gpt-4o']) },
  });

  assert.equal(result.ok, false);
  assert.equal(result.closeCode, 1008);
});

test('response.create accepts backend-compatible top-level model fields', async () => {
  const parsed = await callHelper(
    'parseClientWebSocketFrame',
    JSON.stringify({
      type: 'response.create',
      model: 'gpt-4o',
      input: [{ type: 'message', id: 'msg-1' }],
    })
  );

  assert.equal(parsed.ok, true);

  const result = await callHelper('validateClientFrameBeforeUpstream', {
    frame: parsed.frame,
    session: { apiKey: 'sk-test', allowedModels: new Set(['gpt-4o']) },
  });

  assert.equal(result.ok, true);
  assert.equal(result.requestedModel, 'gpt-4o');
});

test('response.append inherits the last committed model and fails closed when it cannot', async () => {
  const result = await callHelper('validateClientFrameBeforeUpstream', {
    frame: { type: 'response.append', input: [{ type: 'message', id: 'msg-2' }] },
    session: { apiKey: 'sk-test', allowedModels: new Set(['gpt-4o']), lastCommittedModel: '' },
  });

  assert.equal(result.ok, false);
  assert.equal(result.closeCode, 1008);
});

test('response.append inherits the previous top-level model snapshot', async () => {
  const parsed = await callHelper(
    'parseClientWebSocketFrame',
    JSON.stringify({
      type: 'response.append',
      input: [{ type: 'message', id: 'msg-2' }],
    })
  );

  assert.equal(parsed.ok, true);

  const result = await callHelper('validateClientFrameBeforeUpstream', {
    frame: parsed.frame,
    session: {
      apiKey: 'sk-test',
      allowedModels: new Set(['gpt-4o']),
      lastCommittedRequest: {
        type: 'response.create',
        model: 'gpt-4o',
        input: [{ type: 'message', id: 'msg-1' }],
      },
    },
  });

  assert.equal(result.ok, true);
  assert.equal(result.requestedModel, 'gpt-4o');
});

test('response.create re-runs api-user policy after the socket is already open', async () => {
  let called = 0;
  const result = await callHelper('validateClientFrameBeforeUpstream', {
    frame: { type: 'response.create', model: 'gpt-4o', input: [{ type: 'message', id: 'msg-1' }] },
    session: { apiKey: 'sk-test', allowedModels: new Set(['gpt-4o']) },
    recheckPolicy: async () => {
      called += 1;
      return { blocked: true, statusCode: 403, payload: { error: 'api_key_disabled' } };
    },
  });

  assert.equal(called, 1);
  assert.equal(result.ok, false);
  assert.equal(result.statusCode, 403);
});

test('response.append re-runs quota and expiry policy for every turn', async () => {
  let called = 0;
  const result = await callHelper('validateClientFrameBeforeUpstream', {
    frame: { type: 'response.append', input: [{ type: 'message', id: 'msg-2' }] },
    session: { apiKey: 'sk-test', allowedModels: new Set(['gpt-4o']), lastCommittedModel: 'gpt-4o' },
    recheckPolicy: async () => {
      called += 1;
      return { blocked: true, statusCode: 429, payload: { error: 'quota_exceeded' } };
    },
  });

  assert.equal(called, 1);
  assert.equal(result.ok, false);
  assert.equal(result.statusCode, 429);
});

test('handshake policy exceptions fail closed instead of rejecting the upgrade path', async () => {
  const result = await callHelper('evaluateResponsesHandshake', {
    req: {
      method: 'GET',
      url: '/v1/responses',
      headers: { authorization: 'Bearer sk-test', upgrade: 'websocket' },
    },
    extractApiKeyFromHeaders: () => 'sk-test',
    getApiUserPolicyByApiKey: () => ({ enabled: true }),
    getAllowedModelsForApiKey: () => new Set(['gpt-4o']),
    checkApiUserRuntimePolicy: async () => {
      throw new Error('policy backend unavailable');
    },
  });

  assert.equal(result.blocked, true);
  assert.equal(result.allowUpgrade, false);
  assert.equal(result.statusCode, 500);
  assert.equal(result.payload.error, 'policy_check_failed');
});

test('per-turn policy exceptions fail closed instead of rejecting downstream frame handling', async () => {
  const result = await callHelper('validateClientFrameBeforeUpstream', {
    frame: { type: 'response.create', model: 'gpt-4o', input: [{ type: 'message', id: 'msg-1' }] },
    session: { apiKey: 'sk-test', allowedModels: new Set(['gpt-4o']) },
    recheckPolicy: async () => {
      throw new Error('quota backend unavailable');
    },
  });

  assert.equal(result.ok, false);
  assert.equal(result.closeCode, 1011);
  assert.equal(result.statusCode, 500);
  assert.equal(result.payload.error, 'policy_check_failed');
});

test('malformed or non-JSON websocket frames fail closed locally', async () => {
  const result = await callHelper('parseClientWebSocketFrame', 'not-json');
  assert.equal(result.ok, false);
  assert.equal(result.closeCode, 1003);
});

test('unknown request frame types fail closed locally', async () => {
  const result = await callHelper('parseClientWebSocketFrame', JSON.stringify({ type: 'response.delete' }));
  assert.equal(result.ok, false);
  assert.equal(result.closeCode, 1008);
});

test('frames missing required fields fail closed locally', async () => {
  const result = await callHelper('parseClientWebSocketFrame', JSON.stringify({ type: 'response.create' }));
  assert.equal(result.ok, false);
  assert.equal(result.closeCode, 1008);
});

test('upstream websocket headers are sanitized and rewritten to the configured internal backend key', async () => {
  const headers = await callHelper('buildUpstreamWebSocketHeaders', {
    incomingHeaders: {
      authorization: 'Bearer client-key',
      'x-api-key': 'client-key-2',
      'api-key': 'client-key-3',
      connection: 'Upgrade',
      upgrade: 'websocket',
      'sec-websocket-key': 'abc',
      'sec-websocket-protocol': 'responses',
      'x-trace-id': 'trace-1',
    },
    backendRuntimeApiKey: 'sk-backend-internal',
  });

  assert.equal(headers.authorization, 'Bearer sk-backend-internal');
  assert.equal(headers['x-api-key'], undefined);
  assert.equal(headers['api-key'], undefined);
  assert.equal(headers.connection, undefined);
  assert.equal(headers.upgrade, undefined);
  assert.equal(headers['sec-websocket-key'], undefined);
  assert.equal(headers['sec-websocket-protocol'], undefined);
  assert.equal(headers['x-trace-id'], 'trace-1');
});

test('websocket upgrade fails closed when backend base url is not configured', async () => {
  const socket = {
    written: '',
    destroyed: false,
    write(chunk) {
      this.written += String(chunk);
    },
    destroy() {
      this.destroyed = true;
    },
  };

  const result = await callHelper('handleResponsesWebSocketUpgrade', {
    req: { method: 'GET', url: '/v1/responses', headers: { upgrade: 'websocket' } },
    socket,
    head: Buffer.alloc(0),
    backendBaseUrl: '',
    runtimeApiPrefix: '/v1',
  });

  assert.equal(result.blocked, true);
  assert.equal(result.statusCode, 502);
  assert.match(socket.written, /HTTP\/1\.1 502 Forbidden/);
  assert.equal(socket.destroyed, true);
});

test('reserved upstream websocket close codes are sanitized before forwarding downstream', async () => {
  const helpers = await loadProxyHelpers();
  assert.equal(typeof helpers.sanitizeWebSocketCloseCodeForDownstream, 'function');
  assert.equal(helpers.sanitizeWebSocketCloseCodeForDownstream(1006), 1011);
  assert.equal(helpers.sanitizeWebSocketCloseCodeForDownstream(1005), 1011);
  assert.equal(helpers.sanitizeWebSocketCloseCodeForDownstream(1015), 1011);
  assert.equal(helpers.sanitizeWebSocketCloseCodeForDownstream(1000), 1000);
});

test('upstream websocket open wait rejects unexpected non-101 responses', async () => {
  const helpers = await loadProxyHelpers();
  const upstream = new EventEmitter();
  const openPromise = helpers.waitForUpstreamWebSocketOpen(upstream);

  upstream.emit('unexpected-response', {}, { statusCode: 403, statusMessage: 'Forbidden' });

  await assert.rejects(openPromise, /403/);
});

test('upstream websocket open wait rejects close-before-open events', async () => {
  const helpers = await loadProxyHelpers();
  const upstream = new EventEmitter();
  const openPromise = helpers.waitForUpstreamWebSocketOpen(upstream);

  upstream.emit('close', 1006, Buffer.from('gone'));

  await assert.rejects(openPromise, /closed before open/i);
});

test('upstream websocket runtime errors remain handled after open', async () => {
  const helpers = await loadProxyHelpers();
  const upstream = new EventEmitter();
  const runtimeErrors = [];
  const openPromise = helpers.waitForUpstreamWebSocketOpen(upstream, {
    onRuntimeError: (error) => runtimeErrors.push(error instanceof Error ? error.message : String(error)),
  });

  upstream.emit('open');
  await openPromise;

  assert.doesNotThrow(() => upstream.emit('error', new Error('upstream exploded')));
  assert.deepEqual(runtimeErrors, ['upstream exploded']);
});

test('per-turn policy rechecks reload the latest api-user policy state', async () => {
  const session = {
    apiKey: 'sk-test',
    policy: { enabled: true, limitTotal: 100 },
    allowedModels: new Set(['gpt-4o', 'gpt-5.4']),
  };
  let currentPolicy = { enabled: true, limitTotal: 100, allowedModels: new Set(['gpt-4o', 'gpt-5.4']) };
  const seenPolicies = [];

  const recheckPolicy = await callHelper('createResponsesPolicyRecheck', {
    session,
    pathname: '/v1/responses',
    getApiUserPolicyByApiKey: () => currentPolicy,
    checkApiUserRuntimePolicy: async (policy, apiKey, pathname, method) => {
      seenPolicies.push({ policy: { ...policy }, apiKey, pathname, method });
      return policy.enabled
        ? { blocked: false }
        : { blocked: true, statusCode: 403, payload: { error: 'api_key_disabled' } };
    },
  });

  const firstResult = await recheckPolicy();
  currentPolicy = { enabled: false, limitTotal: 1, allowedModels: new Set(['gpt-4o']) };
  const secondResult = await recheckPolicy();

  assert.equal(firstResult.blocked, false);
  assert.equal(secondResult.blocked, true);
  assert.equal(seenPolicies.length, 2);
  assert.equal(seenPolicies[1].policy.enabled, false);
  assert.equal(seenPolicies[1].policy.limitTotal, 1);
  assert.deepEqual([...session.allowedModels], ['gpt-4o']);
  assert.equal(session.policy.enabled, false);
});

test('response.completed usage is recorded through recordUsageEvent', async () => {
  const recorded = [];
  await callHelper('handleUpstreamResponsesFrame', {
    frame: {
      type: 'response.completed',
      response: { model: 'gpt-4o', usage: { total_tokens: 321 } },
    },
    session: { apiKey: 'sk-test', pendingUsage: { requests: 1 } },
    recordUsageEvent: (apiKey, event) => recorded.push({ apiKey, event }),
  });

  assert.equal(recorded.length, 1);
  assert.equal(recorded[0].event.tokens, 321);
});

test('error-only turns record a failed request event without committing usage from a later turn', async () => {
  const recorded = [];
  const session = { apiKey: 'sk-test', pendingUsage: { requests: 1 }, currentTurnId: 'turn-1' };

  await callHelper('handleUpstreamResponsesFrame', {
    frame: { type: 'response.error', response: { id: 'turn-1' }, error: { code: 'bad_request' } },
    session,
    recordUsageEvent: (apiKey, event) => recorded.push({ apiKey, event }),
  });

  await callHelper('handleUpstreamResponsesFrame', {
    frame: {
      type: 'response.completed',
      response: { id: 'turn-2', model: 'gpt-4o', usage: { total_tokens: 777 } },
    },
    session,
    recordUsageEvent: (apiKey, event) => recorded.push({ apiKey, event }),
  });

  assert.equal(recorded.length, 2);
  assert.equal(recorded[0].event.failed, true);
  assert.equal(recorded[0].event.tokens || 0, 0);
  assert.equal(recorded[1].event.failed || false, false);
  assert.equal(recorded[1].event.tokens, 777);
});

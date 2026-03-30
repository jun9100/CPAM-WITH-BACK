import { WebSocket, WebSocketServer } from 'ws';

const POLICY_CLOSE_CODE = 1008;
const INVALID_JSON_CLOSE_CODE = 1003;
const INTERNAL_ERROR_CLOSE_CODE = 1011;
const ALLOWED_CLIENT_FRAME_TYPES = new Set(['response.create', 'response.append']);
const HOP_BY_HOP_HEADERS = new Set([
  'host',
  'connection',
  'upgrade',
  'sec-websocket-version',
  'sec-websocket-key',
  'sec-websocket-extensions',
  'sec-websocket-protocol',
  'content-length',
]);

const getHeaderValue = (value) => {
  if (Array.isArray(value)) return String(value[0] || '').trim();
  return typeof value === 'string' ? value.trim() : '';
};

const getPathnameFromRequest = (req) => {
  try {
    return new URL(req?.url || '/', 'http://localhost').pathname;
  } catch {
    return '/';
  }
};

const normalizeFrameData = (raw) => {
  if (typeof raw === 'string') return raw;
  if (Buffer.isBuffer(raw)) return raw.toString('utf8');
  if (raw instanceof ArrayBuffer) return Buffer.from(raw).toString('utf8');
  if (ArrayBuffer.isView(raw)) return Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength).toString('utf8');
  return '';
};

const extractTotalTokens = (usage) => {
  if (!usage || typeof usage !== 'object') return 0;
  const total = Number(usage.total_tokens);
  if (Number.isFinite(total) && total > 0) return Math.floor(total);
  const input = Number(usage.input_tokens ?? usage.prompt_tokens);
  const output = Number(usage.output_tokens ?? usage.completion_tokens);
  const reasoning = Number(usage.reasoning_tokens);
  const cached = Number(usage.cached_tokens ?? usage.cache_tokens);
  const sum =
    (Number.isFinite(input) && input > 0 ? input : 0) +
    (Number.isFinite(output) && output > 0 ? output : 0) +
    (Number.isFinite(reasoning) && reasoning > 0 ? reasoning : 0) +
    (Number.isFinite(cached) && cached > 0 ? cached : 0);
  return sum > 0 ? Math.floor(sum) : 0;
};

const buildPolicyErrorPayload = (requestedModel) => ({
  error: 'model_not_allowed',
  message: requestedModel ? `API key is not allowed to use model: ${requestedModel}` : 'Requested model is not allowed',
});

const buildPolicyCheckFailurePayload = () => ({
  error: 'policy_check_failed',
  message: 'Unable to evaluate api-user policy',
});

const buildMissingApiKeyPayload = () => ({
  error: 'missing_api_key',
  message: 'API key is required',
});

const buildUnmanagedApiKeyPayload = () => ({
  error: 'api_key_unmanaged',
  message: 'API key is not managed by api-user-management policy',
});

const toWebSocketUrl = (baseUrl, requestUrl) => {
  const target = new URL(requestUrl, baseUrl);
  target.protocol = target.protocol === 'https:' ? 'wss:' : 'ws:';
  return target.toString();
};

export const normalizeResponsesWebSocketRequestTarget = (requestUrl, fallbackPath = '/v1/responses') => {
  const fallback = String(fallbackPath || '/v1/responses').trim() || '/v1/responses';
  try {
    const target = new URL(String(requestUrl || fallback), 'http://localhost');
    return `${target.pathname}${target.search}` || fallback;
  } catch {
    return fallback;
  }
};

const applyCommittedRequest = (session, frame, requestedModel) => {
  session.lastCommittedRequest = frame;
  session.lastCommittedModel = requestedModel;
  session.pendingUsage = { requests: 1 };
};

const writeUpgradeErrorResponse = (socket, statusCode, payload) => {
  const body = JSON.stringify(payload);
  socket.write(
    `HTTP/1.1 ${statusCode} Forbidden\r\n` +
      'Content-Type: application/json\r\n' +
      'Connection: close\r\n' +
      `Content-Length: ${Buffer.byteLength(body)}\r\n` +
      '\r\n' +
      body
  );
  socket.destroy();
};

export const isResponsesWebSocketRoute = ({ method, pathname, headers = {} }) =>
  String(method || '').toUpperCase() === 'GET' &&
  pathname === '/v1/responses' &&
  getHeaderValue(headers.upgrade).toLowerCase() === 'websocket';

export const isResponsesWebSocketUpgrade = (req) =>
  isResponsesWebSocketRoute({
    method: req?.method,
    pathname: getPathnameFromRequest(req),
    headers: req?.headers || {},
  });

export const evaluateResponsesHandshake = async (ctx) => {
  const req = ctx.req || { headers: ctx.headers || {}, method: ctx.method };
  const pathname = ctx.pathname || getPathnameFromRequest(req);
  const method = String(ctx.method || req.method || 'GET').toUpperCase();
  const apiKey = ctx.apiKey ?? ctx.extractApiKeyFromHeaders?.(req.headers || {}) ?? '';
  const requireManagedApiKey = Boolean(ctx.requireManagedApiKey);
  const policy = ctx.policy ?? ctx.getApiUserPolicyByApiKey?.(apiKey) ?? null;
  const allowedModels = ctx.allowedModels ?? ctx.getAllowedModelsForApiKey?.(apiKey) ?? null;

  if (requireManagedApiKey && !apiKey) {
    return {
      blocked: true,
      allowUpgrade: false,
      statusCode: 401,
      payload: buildMissingApiKeyPayload(),
      apiKey,
      policy,
      allowedModels,
    };
  }

  if (requireManagedApiKey && !policy) {
    return {
      blocked: true,
      allowUpgrade: false,
      statusCode: 403,
      payload: buildUnmanagedApiKeyPayload(),
      apiKey,
      policy,
      allowedModels,
    };
  }

  let runtimePolicyResult;
  try {
    runtimePolicyResult =
      ctx.runtimePolicyResult ??
      (policy ? await ctx.checkApiUserRuntimePolicy?.(policy, apiKey, pathname, method) : { blocked: false });
  } catch {
    return {
      blocked: true,
      allowUpgrade: false,
      statusCode: 500,
      payload: buildPolicyCheckFailurePayload(),
      apiKey,
      policy,
      allowedModels,
    };
  }

  if (runtimePolicyResult?.blocked) {
    return {
      blocked: true,
      allowUpgrade: false,
      statusCode: Number(runtimePolicyResult.statusCode) || 403,
      payload: runtimePolicyResult.payload || { error: 'forbidden' },
      apiKey,
      policy,
      allowedModels,
    };
  }

  return {
    blocked: false,
    allowUpgrade: true,
    apiKey,
    policy,
    allowedModels,
    pathname,
    method,
  };
};

export const resolveRequestedModelForWebSocketFrame = (frame, lastCommittedRequest) => {
  if (!frame || typeof frame !== 'object') return '';
  if (frame.type === 'response.create') {
    const model =
      typeof frame.model === 'string'
        ? frame.model.trim()
        : typeof frame.response?.model === 'string'
          ? frame.response.model.trim()
          : '';
    return model;
  }
  if (frame.type === 'response.append') {
    if (typeof lastCommittedRequest === 'string') return lastCommittedRequest.trim();
    const lastModel =
      typeof lastCommittedRequest?.model === 'string'
        ? lastCommittedRequest.model.trim()
        : typeof lastCommittedRequest?.response?.model === 'string'
          ? lastCommittedRequest.response.model.trim()
          : typeof lastCommittedRequest?.lastCommittedModel === 'string'
            ? lastCommittedRequest.lastCommittedModel.trim()
            : '';
    return lastModel;
  }
  return '';
};

export const buildUpstreamWebSocketHeaders = ({ incomingHeaders = {}, backendRuntimeApiKey = '' }) => {
  const nextHeaders = {};

  Object.entries(incomingHeaders).forEach(([rawKey, rawValue]) => {
    const key = String(rawKey || '').toLowerCase();
    if (!key || HOP_BY_HOP_HEADERS.has(key)) return;
    if (rawValue === undefined) return;
    if (backendRuntimeApiKey && (key === 'authorization' || key === 'x-api-key' || key === 'api-key')) return;
    nextHeaders[key] = rawValue;
  });

  if (backendRuntimeApiKey) {
    nextHeaders.authorization = `Bearer ${backendRuntimeApiKey}`;
    delete nextHeaders['x-api-key'];
    delete nextHeaders['api-key'];
  }

  return nextHeaders;
};

export const sanitizeWebSocketCloseCodeForDownstream = (code) => {
  const value = Number(code);
  if (!Number.isInteger(value)) return 1000;
  if (value < 1000 || value >= 5000) return INTERNAL_ERROR_CLOSE_CODE;
  if ([1004, 1005, 1006, 1015].includes(value)) return INTERNAL_ERROR_CLOSE_CODE;
  return value;
};

export const waitForUpstreamWebSocketOpen = (upstream, { onRuntimeError } = {}) =>
  new Promise((resolve, reject) => {
    let settled = false;

    const cleanupBeforeOpen = () => {
      upstream.off('open', handleOpen);
      upstream.off('unexpected-response', handleUnexpectedResponse);
      upstream.off('close', handleCloseBeforeOpen);
    };

    const cleanupAll = () => {
      cleanupBeforeOpen();
      upstream.off('error', handleError);
    };

    const settle = (fn, value) => {
      if (settled) return;
      settled = true;
      cleanupBeforeOpen();
      fn(value);
    };

    const handleOpen = () => settle(resolve, upstream);
    const handleError = (error) => {
      const nextError = error instanceof Error ? error : new Error(String(error || 'upstream websocket error'));
      if (!settled) {
        settled = true;
        cleanupAll();
        reject(nextError);
        return;
      }
      if (typeof onRuntimeError === 'function') {
        onRuntimeError(nextError);
      }
    };
    const handleUnexpectedResponse = (_request, response) => {
      const statusCode = Number(response?.statusCode) || 502;
      const statusMessage = String(response?.statusMessage || '').trim();
      const suffix = statusMessage ? ` ${statusMessage}` : '';
      cleanupAll();
      settle(reject, new Error(`unexpected upstream response: ${statusCode}${suffix}`));
    };
    const handleCloseBeforeOpen = (code) => {
      const closeCode = Number.isInteger(Number(code)) ? Number(code) : 1006;
      cleanupAll();
      settle(reject, new Error(`upstream socket closed before open (${closeCode})`));
    };

    upstream.once('open', handleOpen);
    upstream.on('error', handleError);
    upstream.once('unexpected-response', handleUnexpectedResponse);
    upstream.once('close', handleCloseBeforeOpen);
  });

export const usageEventFromResponsesTerminalFrame = ({ requestedModel, frame, statusCode }) => {
  if (!frame || typeof frame !== 'object') return null;

  if (frame.type === 'response.completed') {
    return {
      timestampMs: Date.now(),
      requests: 1,
      tokens: extractTotalTokens(frame.response?.usage),
      failed: false,
      statusCode: Number(statusCode) || 200,
      model: requestedModel || (typeof frame.response?.model === 'string' ? frame.response.model.trim() : ''),
    };
  }

  if (frame.type === 'response.error' || frame.type === 'error') {
    return {
      timestampMs: Date.now(),
      requests: 1,
      tokens: 0,
      failed: true,
      statusCode: Number(statusCode ?? frame.status ?? frame.error?.status) || 500,
      model: requestedModel || (typeof frame.response?.model === 'string' ? frame.response.model.trim() : ''),
    };
  }

  return null;
};

export const parseClientWebSocketFrame = (raw) => {
  const text = normalizeFrameData(raw);
  if (!text) {
    return { ok: false, closeCode: INVALID_JSON_CLOSE_CODE, payload: { error: 'invalid_frame' } };
  }

  let frame;
  try {
    frame = JSON.parse(text);
  } catch {
    return { ok: false, closeCode: INVALID_JSON_CLOSE_CODE, payload: { error: 'invalid_json' } };
  }

  if (!frame || typeof frame !== 'object' || Array.isArray(frame)) {
    return { ok: false, closeCode: INVALID_JSON_CLOSE_CODE, payload: { error: 'invalid_frame' } };
  }

  if (!ALLOWED_CLIENT_FRAME_TYPES.has(frame.type)) {
    return { ok: false, closeCode: POLICY_CLOSE_CODE, payload: { error: 'unsupported_frame_type' } };
  }

  if (frame.input === undefined) {
    return { ok: false, closeCode: POLICY_CLOSE_CODE, payload: { error: 'missing_input' } };
  }

  if (frame.type === 'response.create') {
    const model =
      typeof frame.model === 'string'
        ? frame.model.trim()
        : typeof frame.response?.model === 'string'
          ? frame.response.model.trim()
          : '';
    if (!model) {
      return { ok: false, closeCode: POLICY_CLOSE_CODE, payload: { error: 'missing_model' } };
    }
  }

  return { ok: true, frame, raw: text };
};

export const validateClientFrameBeforeUpstream = async ({ frame, session, recheckPolicy }) => {
  const requestedModel = resolveRequestedModelForWebSocketFrame(frame, session?.lastCommittedRequest || session);
  if (!requestedModel) {
    return { ok: false, closeCode: POLICY_CLOSE_CODE, payload: { error: 'missing_model' } };
  }

  if (typeof recheckPolicy === 'function') {
    try {
      const policyResult = await recheckPolicy();
      if (policyResult?.blocked) {
        return {
          ok: false,
          closeCode: POLICY_CLOSE_CODE,
          statusCode: Number(policyResult.statusCode) || 403,
          payload: policyResult.payload || { error: 'forbidden' },
        };
      }
    } catch {
      return {
        ok: false,
        closeCode: INTERNAL_ERROR_CLOSE_CODE,
        statusCode: 500,
        payload: buildPolicyCheckFailurePayload(),
      };
    }
  }

  if (session?.allowedModels instanceof Set && session.allowedModels.size && !session.allowedModels.has(requestedModel)) {
    return {
      ok: false,
      closeCode: POLICY_CLOSE_CODE,
      statusCode: 403,
      payload: buildPolicyErrorPayload(requestedModel),
    };
  }

  return { ok: true, requestedModel };
};

export const createResponsesPolicyRecheck = ({ session, pathname, getApiUserPolicyByApiKey, checkApiUserRuntimePolicy }) =>
  async () => {
    const currentPolicy =
      (typeof getApiUserPolicyByApiKey === 'function' ? getApiUserPolicyByApiKey(session?.apiKey) : null) ||
      session?.policy ||
      null;

    if (!currentPolicy || typeof checkApiUserRuntimePolicy !== 'function') {
      return { blocked: false };
    }

    session.policy = currentPolicy;
    session.allowedModels =
      currentPolicy.allowedModels instanceof Set && currentPolicy.allowedModels.size ? currentPolicy.allowedModels : null;
    return checkApiUserRuntimePolicy(currentPolicy, session.apiKey, pathname, 'GET');
  };

export const handleUpstreamResponsesFrame = async ({ frame, session, recordUsageEvent }) => {
  const requestedModel = session?.lastCommittedModel || resolveRequestedModelForWebSocketFrame(
    { type: 'response.append', input: [] },
    session?.lastCommittedRequest || session
  );
  const usageEvent = usageEventFromResponsesTerminalFrame({
    requestedModel,
    frame,
  });
  if (!usageEvent) return { recorded: false };

  const pendingUsage = session?.pendingUsage || {};
  const event = {
    ...usageEvent,
    requests: Number(pendingUsage.requests) > 0 ? Math.floor(Number(pendingUsage.requests)) : usageEvent.requests,
  };
  recordUsageEvent?.(session?.apiKey, event);
  return { recorded: true, event };
};

export const handleResponsesWebSocketUpgrade = async (ctx) => {
  if (!String(ctx.backendBaseUrl || '').trim()) {
    const payload = {
      error: 'Backend is not configured',
      hint: 'Set BACKEND_BASE_URL, e.g. BACKEND_BASE_URL=http://host.docker.internal:8317',
      path: getPathnameFromRequest(ctx.req),
    };
    writeUpgradeErrorResponse(ctx.socket, 502, payload);
    return { blocked: true, allowUpgrade: false, statusCode: 502, payload };
  }

  const handshakeDecision = await evaluateResponsesHandshake(ctx);
  if (handshakeDecision.blocked) {
    writeUpgradeErrorResponse(ctx.socket, handshakeDecision.statusCode, handshakeDecision.payload || { error: 'forbidden' });
    return handshakeDecision;
  }

  const pathname = handshakeDecision.pathname || `${ctx.runtimeApiPrefix || '/v1'}/responses`;
  const requestUrl = normalizeResponsesWebSocketRequestTarget(ctx.req.url, pathname);
  const targetUrl = toWebSocketUrl(ctx.backendBaseUrl, requestUrl);
  const wss = new WebSocketServer({ noServer: true, clientTracking: false });

  await new Promise((resolve) => {
    wss.handleUpgrade(ctx.req, ctx.socket, ctx.head, (downstreamSocket) => {
      const session = {
        apiKey: handshakeDecision.apiKey,
        policy: handshakeDecision.policy,
        allowedModels: handshakeDecision.allowedModels,
        lastCommittedRequest: null,
        lastCommittedModel: '',
        pendingUsage: { requests: 1 },
      };
      const recheckPolicy = createResponsesPolicyRecheck({
        session,
        pathname,
        getApiUserPolicyByApiKey: ctx.getApiUserPolicyByApiKey,
        checkApiUserRuntimePolicy: ctx.checkApiUserRuntimePolicy,
      });
      let upstreamSocket = null;
      let upstreamPromise = null;

      const ensureUpstreamSocket = () => {
        if (upstreamSocket && upstreamSocket.readyState === WebSocket.OPEN) return Promise.resolve(upstreamSocket);
        if (upstreamPromise) return upstreamPromise;
        upstreamPromise = new Promise((resolveUpstream, rejectUpstream) => {
          const headers = buildUpstreamWebSocketHeaders({
            incomingHeaders: ctx.req.headers || {},
            backendRuntimeApiKey: ctx.backendRuntimeApiKey,
          });
          const upstream = new WebSocket(targetUrl, { headers });
          upstreamSocket = upstream;
          upstream.on('message', (message, isBinary) => {
            void (async () => {
              try {
                if (isBinary) {
                  if (downstreamSocket.readyState === WebSocket.OPEN) {
                    downstreamSocket.send(message, { binary: true });
                  }
                  return;
                }
                const text = normalizeFrameData(message);
                try {
                  const parsed = JSON.parse(text);
                  await handleUpstreamResponsesFrame({
                    frame: parsed,
                    session,
                    recordUsageEvent: ctx.recordUsageEvent,
                  });
                } catch {
                  // Upstream frames are forwarded even when they are not parseable JSON.
                }
                if (downstreamSocket.readyState === WebSocket.OPEN) {
                  downstreamSocket.send(text);
                }
              } catch {
                if (downstreamSocket.readyState === WebSocket.OPEN) {
                  downstreamSocket.close(INTERNAL_ERROR_CLOSE_CODE, 'upstream frame handling failed');
                }
              }
            })();
          });
          upstream.on('close', (code, reason) => {
            if (downstreamSocket.readyState === WebSocket.OPEN || downstreamSocket.readyState === WebSocket.CONNECTING) {
              downstreamSocket.close(sanitizeWebSocketCloseCodeForDownstream(code), reason.toString());
            }
          });

          waitForUpstreamWebSocketOpen(upstream).then(
            (openedUpstream) => {
              upstreamPromise = null;
              resolveUpstream(openedUpstream);
            },
            (error) => {
              upstreamPromise = null;
              rejectUpstream(error);
            }
          );
        });
        return upstreamPromise;
      };

      downstreamSocket.on('message', (message, isBinary) => {
        void (async () => {
          try {
            if (isBinary) {
              downstreamSocket.close(INVALID_JSON_CLOSE_CODE, 'binary frames are not supported');
              return;
            }

            const parsed = parseClientWebSocketFrame(message);
            if (!parsed.ok) {
              downstreamSocket.close(parsed.closeCode, 'invalid client frame');
              return;
            }

            const validation = await validateClientFrameBeforeUpstream({
              frame: parsed.frame,
              session,
              recheckPolicy,
            });
            if (!validation.ok) {
              downstreamSocket.close(validation.closeCode || POLICY_CLOSE_CODE, 'blocked by policy');
              return;
            }

            applyCommittedRequest(session, parsed.frame, validation.requestedModel);

            try {
              const upstream = await ensureUpstreamSocket();
              upstream.send(parsed.raw);
            } catch {
              if (downstreamSocket.readyState === WebSocket.OPEN) {
                downstreamSocket.close(INTERNAL_ERROR_CLOSE_CODE, 'upstream unavailable');
              }
            }
          } catch {
            if (downstreamSocket.readyState === WebSocket.OPEN) {
              downstreamSocket.close(INTERNAL_ERROR_CLOSE_CODE, 'downstream frame handling failed');
            }
          }
        })();
      });

      downstreamSocket.on('close', () => {
        if (upstreamSocket && upstreamSocket.readyState <= WebSocket.OPEN) {
          upstreamSocket.close();
        }
      });
      downstreamSocket.on('error', () => {
        if (upstreamSocket && upstreamSocket.readyState <= WebSocket.OPEN) {
          upstreamSocket.close();
        }
      });

      resolve();
    });
  });

  return handshakeDecision;
};

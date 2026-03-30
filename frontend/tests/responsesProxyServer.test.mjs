import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { WebSocket, WebSocketServer } from 'ws';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));

const createProxyFixture = async (t) => {
  const fixtureRoot = await fs.mkdtemp(path.join(repoRoot, '.tmp-responses-proxy-'));
  const distDir = path.join(fixtureRoot, 'dist');

  await fs.mkdir(distDir, { recursive: true });
  await fs.writeFile(path.join(distDir, 'index.html'), '<!doctype html><html><body>index</body></html>');
  await fs.writeFile(path.join(distDir, 'management.html'), '<!doctype html><html><body>management</body></html>');
  await fs.cp(path.join(repoRoot, 'docker'), path.join(fixtureRoot, 'docker'), { recursive: true });

  t.after(async () => {
    await fs.rm(fixtureRoot, { recursive: true, force: true });
  });

  return fixtureRoot;
};

const listen = async (server) => {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  return server.address().port;
};

const startBackend = async (t, handlers) => {
  const server = http.createServer((req, res) => {
    handlers.onRequest(req, res);
  });
  if (handlers.onUpgrade) {
    server.on('upgrade', handlers.onUpgrade);
  }

  const port = await listen(server);
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
  });
  return {
    port,
    baseUrl: `http://127.0.0.1:${port}`
  };
};

const waitForProxyReady = async (port) => {
  const startedAt = Date.now();
  while (Date.now() - startedAt < 5000) {
    try {
      const statusCode = await new Promise((resolve, reject) => {
        const req = http.get(`http://127.0.0.1:${port}/api/health`, (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        });
        req.on('error', reject);
      });
      if (statusCode === 200) return;
    } catch {
      // Keep polling until timeout.
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`proxy did not start on port ${port}`);
};

const startProxy = async (t, fixtureRoot, backendBaseUrl, envOverrides = {}) => {
  const probeServer = http.createServer();
  const port = await listen(probeServer);
  await new Promise((resolve) => probeServer.close(resolve));

  const child = spawn('node', ['docker/server.mjs'], {
    cwd: fixtureRoot,
    env: {
      ...process.env,
      PORT: String(port),
      BACKEND_BASE_URL: backendBaseUrl,
      ...envOverrides,
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });

  t.after(() => {
    if (!child.killed) child.kill('SIGTERM');
  });

  child.once('exit', (code) => {
    if (code !== 0 && code !== null) {
      throw new Error(`proxy exited early with code ${code}: ${stderr}`);
    }
  });

  await waitForProxyReady(port);
  return { port, child };
};

const readFirstResponseChunk = async (port, headers = {}) => {
  return new Promise((resolve, reject) => {
    const request = http.request(
      {
        host: '127.0.0.1',
        port,
        path: '/v1/responses',
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...headers,
        }
      },
      (response) => {
        response.setEncoding('utf8');
        response.once('data', (chunk) => {
          request.destroy();
          response.destroy();
          resolve(chunk);
        });
      }
    );

    const timeout = setTimeout(() => {
      request.destroy(new Error('timed out waiting for first proxied chunk'));
    }, 700);

    request.on('error', (error) => {
      clearTimeout(timeout);
      reject(error);
    });

    request.on('close', () => {
      clearTimeout(timeout);
    });

    request.end(JSON.stringify({ model: 'gpt-5.4-mini', input: 'ping', stream: true }));
  });
};

const sendRawUpgradeRequest = async (port, headers = {}) => {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: '127.0.0.1', port });
    let payload = '';

    socket.setEncoding('utf8');
    socket.setTimeout(1000, () => {
      socket.destroy(new Error('timed out waiting for upgrade response'));
    });

    socket.on('connect', () => {
      const extraHeaders = Object.entries(headers)
        .map(([key, value]) => `${key}: ${value}`);
      socket.write(
        [
          'GET /v1/responses HTTP/1.1',
          'Host: 127.0.0.1',
          'Connection: Upgrade',
          'Upgrade: websocket',
          'Sec-WebSocket-Version: 13',
          'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
          ...extraHeaders,
          '',
          ''
        ].join('\r\n')
      );
    });

    socket.on('data', (chunk) => {
      payload += chunk;
    });

    socket.on('end', () => {
      resolve(payload);
    });

    socket.on('error', reject);
  });
};

const writeApiUserConfig = async (fixtureRoot, users) => {
  const lines = ['api-user-management:', '  version: 2', '  users:'];
  for (const user of users) {
    lines.push(`    - id: ${user.id}`);
    lines.push(`      name: ${user.name}`);
    lines.push(`      api-key: ${user.apiKey}`);
    lines.push(`      enabled: ${user.enabled === false ? 'false' : 'true'}`);
    lines.push(`      quota-metric: ${user.quotaMetric || 'tokens'}`);
    lines.push(`      quota-limit: ${user.quotaLimit ?? 0}`);
    lines.push(`      limit-5h: ${user.limit5h ?? 0}`);
    lines.push(`      limit-weekly: ${user.limitWeekly ?? 0}`);
    lines.push(`      limit-total: ${user.limitTotal ?? 0}`);
    lines.push(`      valid-days: ${user.validDays ?? 0}`);
  }
  lines.push('api-keys:');
  for (const user of users) {
    lines.push(`  - ${user.apiKey}`);
  }
  lines.push('');

  const configPath = path.join(fixtureRoot, 'config.yaml');
  await fs.writeFile(configPath, lines.join('\n'), 'utf8');
  return configPath;
};

const postRuntimeRequest = async (port, apiKey, body, pathName = '/v1/responses') =>
  await new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: pathName,
        method: 'POST',
        headers: {
          authorization: `Bearer ${apiKey}`,
          'content-type': 'application/json',
        },
      },
      (res) => {
        let responseBody = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          responseBody += chunk;
        });
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            body: responseBody,
          });
        });
      }
    );

    req.on('error', reject);
    req.end(JSON.stringify(body));
  });

test('streams /v1/responses without waiting for the upstream to finish', async (t) => {
  const backend = await startBackend(t, {
    onRequest(req, res) {
      if (req.url !== '/v1/responses') {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache'
      });
      res.write('data: {"type":"response.created"}\n\n');
      setTimeout(() => {
        res.end('data: [DONE]\n\n');
      }, 1500);
    }
  });
  const fixtureRoot = await createProxyFixture(t);
  const { port } = await startProxy(t, fixtureRoot, backend.baseUrl);

  const firstChunk = await readFirstResponseChunk(port);

  assert.match(firstChunk, /response\.created/);
});

test('proxies websocket upgrades for GET /v1/responses', async (t) => {
  const backend = await startBackend(t, {
    onRequest(_req, res) {
      res.writeHead(426, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('upgrade required');
    }
  });
  const fixtureRoot = await createProxyFixture(t);
  const { port } = await startProxy(t, fixtureRoot, backend.baseUrl);

  const opened = await new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/v1/responses`);
    const timeout = setTimeout(() => {
      ws.terminate();
      reject(new Error('timed out waiting for websocket open'));
    }, 2000);

    ws.on('open', () => {
      clearTimeout(timeout);
      ws.close();
      resolve(true);
    });
    ws.on('error', (error) => {
      clearTimeout(timeout);
      reject(error);
    });
  });

  assert.equal(opened, true);
});

test('rewrites runtime authorization header before proxying /v1/responses', async (t) => {
  let seenAuthorization = '';
  const backend = await startBackend(t, {
    onRequest(req, res) {
      seenAuthorization = String(req.headers.authorization || '');
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache'
      });
      res.end('data: [DONE]\n\n');
    }
  });
  const fixtureRoot = await createProxyFixture(t);
  const { port } = await startProxy(t, fixtureRoot, backend.baseUrl, {
    BACKEND_RUNTIME_API_KEY: 'sk-backend-internal',
  });

  await readFirstResponseChunk(port, {
    authorization: 'Bearer sk-client-public',
  });

  assert.equal(seenAuthorization, 'Bearer sk-backend-internal');
});

test('rewrites runtime authorization header for websocket upgrades', async (t) => {
  let seenAuthorization = '';
  let seenClientFrame = '';
  const backendWss = new WebSocketServer({ noServer: true });
  t.after(() => {
    backendWss.close();
  });
  const backend = await startBackend(t, {
    onRequest(_req, res) {
      res.writeHead(426, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('upgrade required');
    },
    onUpgrade(req, socket, head) {
      seenAuthorization = String(req.headers.authorization || '');
      backendWss.handleUpgrade(req, socket, head, (ws) => {
        ws.on('message', (data) => {
          seenClientFrame = String(data);
          ws.send(JSON.stringify({ type: 'response.completed', response: { model: 'gpt-5.4', usage: { total_tokens: 12 } } }));
          ws.close();
        });
      });
    }
  });
  const fixtureRoot = await createProxyFixture(t);
  const { port } = await startProxy(t, fixtureRoot, backend.baseUrl, {
    BACKEND_RUNTIME_API_KEY: 'sk-backend-internal',
  });

  await new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/v1/responses`, {
      headers: {
        Authorization: 'Bearer sk-client-public',
      },
    });

    const timeout = setTimeout(() => {
      ws.terminate();
      reject(new Error('timed out waiting for proxied websocket flow'));
    }, 2000);

    ws.on('open', () => {
      ws.send(JSON.stringify({ type: 'response.create', model: 'gpt-5.4', input: 'ping' }));
    });
    ws.on('message', () => {});
    ws.on('close', () => {
      clearTimeout(timeout);
      resolve();
    });
    ws.on('error', (error) => {
      clearTimeout(timeout);
      reject(error);
    });
  });

  assert.equal(seenAuthorization, 'Bearer sk-backend-internal');
  assert.match(seenClientFrame, /response\.create/);
});

test('rejects unmanaged runtime requests before rewriting authorization to the internal backend key', async (t) => {
  let backendRequests = 0;
  const backend = await startBackend(t, {
    onRequest(_req, res) {
      backendRequests += 1;
      res.writeHead(200, {
        'content-type': 'application/json',
      });
      res.end(JSON.stringify({ ok: true }));
    }
  });
  const fixtureRoot = await createProxyFixture(t);
  const configPath = await writeApiUserConfig(fixtureRoot, [
    {
      id: 'managed-user',
      name: 'managed-user',
      apiKey: 'sk-managed-user',
    },
  ]);
  const { port } = await startProxy(t, fixtureRoot, backend.baseUrl, {
    API_USER_CONFIG_PATH: configPath,
    API_USER_USAGE_SOURCES: 'runtime',
    API_USER_DB_ENABLED: 'false',
    BACKEND_RUNTIME_API_KEY: 'sk-backend-internal',
  });

  const response = await postRuntimeRequest(port, 'sk-unmanaged-user', {
    model: 'gpt-5.4',
    input: 'Reply with exactly: ok',
  });

  assert.equal(response.status, 403);
  assert.match(response.body, /api_key_unmanaged/);
  assert.equal(backendRequests, 0);
});

test('rejects unmanaged websocket upgrades before proxying them to the backend', async (t) => {
  let backendUpgradeCount = 0;
  const backend = await startBackend(t, {
    onRequest(_req, res) {
      res.writeHead(426, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('upgrade required');
    },
    onUpgrade(_req, socket) {
      backendUpgradeCount += 1;
      socket.write(
        [
          'HTTP/1.1 101 Switching Protocols',
          'Connection: Upgrade',
          'Upgrade: websocket',
          'Sec-WebSocket-Accept: test-accept',
          '',
          'proxied'
        ].join('\r\n')
      );
      socket.end();
    }
  });
  const fixtureRoot = await createProxyFixture(t);
  const configPath = await writeApiUserConfig(fixtureRoot, [
    {
      id: 'managed-user',
      name: 'managed-user',
      apiKey: 'sk-managed-user',
    },
  ]);
  const { port } = await startProxy(t, fixtureRoot, backend.baseUrl, {
    API_USER_CONFIG_PATH: configPath,
    API_USER_USAGE_SOURCES: 'runtime',
    API_USER_DB_ENABLED: 'false',
    BACKEND_RUNTIME_API_KEY: 'sk-backend-internal',
  });

  const payload = await sendRawUpgradeRequest(port, {
    Authorization: 'Bearer sk-unmanaged-user',
  });

  assert.match(payload, /HTTP\/1\.1 403 Forbidden/);
  assert.match(payload, /api_key_unmanaged/);
  assert.equal(backendUpgradeCount, 0);
});

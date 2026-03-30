import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));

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

const createProxyFixture = async (t) => {
  const fixtureRoot = await fs.mkdtemp(path.join(repoRoot, '.tmp-usage-source-priority-'));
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

const startBackend = async (t, usagePayload) => {
  const server = http.createServer((req, res) => {
    if (req.url === '/v0/management/usage') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(usagePayload));
      return;
    }

    if (req.url === '/v0/management/config') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
  });

  const port = await listen(server);
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  return {
    baseUrl: `http://127.0.0.1:${port}`,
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

const startProxy = async (t, fixtureRoot, backendBaseUrl, configPath, usagePath) => {
  const probeServer = http.createServer();
  const port = await listen(probeServer);
  await new Promise((resolve) => probeServer.close(resolve));

  const child = spawn('node', ['docker/server.mjs'], {
    cwd: fixtureRoot,
    env: {
      ...process.env,
      PORT: String(port),
      BACKEND_BASE_URL: backendBaseUrl,
      API_USER_CONFIG_PATH: configPath,
      API_USER_USAGE_STORE_PATH: usagePath,
      API_USER_USAGE_SOURCES: 'runtime,backend',
      API_USER_DB_ENABLED: 'false',
      API_USER_MANAGEMENT_KEY: 'test-management-key',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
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
  return { port };
};

const writeConfig = async (configPath, apiKey) => {
  const yaml = [
    'api-user-management:',
    '  version: 2',
    '  users:',
    '    - id: u1',
    '      name: local-user',
    `      api-key: ${apiKey}`,
    '      enabled: true',
    '      quota-metric: tokens',
    '      quota-limit: 100000',
    '      limit-5h: 0',
    '      limit-weekly: 0',
    '      limit-total: 0',
    '      valid-days: 0',
    'api-keys:',
    `  - ${apiKey}`,
    '',
  ].join('\n');

  await fs.writeFile(configPath, yaml, 'utf8');
};

const writeUsage = async (usagePath, apiKey, tokens) => {
  const nowMs = Date.now();
  await fs.writeFile(
    usagePath,
    JSON.stringify({
      version: 1,
      updated_at: new Date(nowMs).toISOString(),
      events: {
        [apiKey]: [{ ts: nowMs - 1000, req: 1, tok: tokens, fail: false, model: 'gpt-5.4', statusCode: 200 }],
      },
    }),
    'utf8'
  );
};

const requestManagementUsage = async (port) =>
  await new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: '/v0/management/usage',
        method: 'GET',
        headers: {
          authorization: 'Bearer test-management-key',
        },
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          body += chunk;
        });
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            body,
          });
        });
      }
    );
    req.on('error', reject);
    req.end();
  });

test('management usage follows local-first usage sources for overlapping api keys', async (t) => {
  const apiKey = 'sk-priority-test';
  const backend = await startBackend(t, {
    usage: {
      apis: {
        [apiKey]: {
          total_requests: 40,
          total_tokens: 945174,
          models: {
            'gpt-5.4': {
              total_requests: 40,
              total_tokens: 945174,
              details: [
                {
                  timestamp: '2026-03-24T00:00:00.000Z',
                  failed: false,
                  tokens: { total_tokens: 945174 },
                },
              ],
            },
          },
        },
      },
    },
  });
  const fixtureRoot = await createProxyFixture(t);
  const configPath = path.join(fixtureRoot, 'config.yaml');
  const usagePath = path.join(fixtureRoot, 'runtime.json');

  await writeConfig(configPath, apiKey);
  await writeUsage(usagePath, apiKey, 32);

  const { port } = await startProxy(t, fixtureRoot, backend.baseUrl, configPath, usagePath);
  const response = await requestManagementUsage(port);

  assert.equal(response.status, 200);

  const payload = JSON.parse(response.body);
  const apiUsage = payload.usage.apis[apiKey];
  assert.equal(apiUsage.total_requests, 1);
  assert.equal(apiUsage.total_tokens, 32);
});

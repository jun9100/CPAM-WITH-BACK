import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));

test('Dockerfile copies usage payload selection helper into runtime image', async () => {
  const dockerfile = await fs.readFile(path.join(repoRoot, 'Dockerfile'), 'utf8');
  assert.match(
    dockerfile,
    /COPY\s+docker\/usagePayloadSelection\.mjs\s+\.\/usagePayloadSelection\.mjs/
  );
});

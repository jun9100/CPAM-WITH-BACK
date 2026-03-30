import test from 'node:test';
import assert from 'node:assert/strict';

import { resolveReusableApiClientConfig } from '../src/utils/apiClientConfig.ts';

test('returns null when management key exists without an api base', () => {
  const result = resolveReusableApiClientConfig({
    apiBase: '',
    managementKey: 'secret-key'
  });

  assert.equal(result, null);
});

test('returns null when api base exists without a management key', () => {
  const result = resolveReusableApiClientConfig({
    apiBase: 'http://example.com/v0/management',
    managementKey: ''
  });

  assert.equal(result, null);
});

test('returns a reusable config only when both api base and management key are present', () => {
  const result = resolveReusableApiClientConfig({
    apiBase: 'http://example.com/v0/management',
    managementKey: 'secret-key'
  });

  assert.deepEqual(result, {
    apiBase: 'http://example.com/v0/management',
    managementKey: 'secret-key'
  });
});

import test from 'node:test';
import assert from 'node:assert/strict';

import { resolveLoginFormState } from '../src/utils/loginForm.ts';

test('prefers the latest restored auth snapshot when pre-filling the login form', () => {
  const result = resolveLoginFormState({
    detectedBase: 'http://detected.example.com',
    authSnapshot: {
      apiBase: 'http://restored.example.com',
      managementKey: 'restored-key',
      rememberPassword: true
    }
  });

  assert.deepEqual(result, {
    apiBase: 'http://restored.example.com',
    managementKey: 'restored-key',
    rememberPassword: true
  });
});

test('falls back to the detected base when no auth snapshot is available', () => {
  const result = resolveLoginFormState({
    detectedBase: 'http://detected.example.com',
    authSnapshot: {
      apiBase: '',
      managementKey: '',
      rememberPassword: false
    }
  });

  assert.deepEqual(result, {
    apiBase: 'http://detected.example.com',
    managementKey: '',
    rememberPassword: false
  });
});

import assert from 'node:assert/strict';
import test from 'node:test';

import { serializeOpenAIProvider } from '../src/services/api/providers';
import { normalizeOpenAIProvider } from '../src/services/api/transformers';

test('normalizes disabled openai compatibility providers from management payloads', () => {
  const provider = normalizeOpenAIProvider({
    name: 'cpam-ai',
    'base-url': 'https://api.example.com',
    disabled: true,
    'api-key-entries': [{ 'api-key': 'sk-test' }]
  });

  assert.ok(provider);
  assert.equal(provider.disabled, true);
});

test('serializes disabled openai compatibility providers back to management payloads', () => {
  const payload = serializeOpenAIProvider({
    name: 'cpam-ai',
    baseUrl: 'https://api.example.com',
    disabled: true,
    apiKeyEntries: [{ apiKey: 'sk-test' }]
  });

  assert.equal(payload.disabled, true);
});

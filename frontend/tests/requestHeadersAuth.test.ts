import test from 'node:test';
import assert from 'node:assert/strict';

import { requestHasAuthorizationHeader } from '../src/utils/requestHeadersAuth.ts';

test('detects authorization from direct header properties', () => {
  assert.equal(
    requestHasAuthorizationHeader({
      Authorization: 'Bearer secret'
    }),
    true
  );
});

test('detects authorization from headers objects that only expose get()', () => {
  assert.equal(
    requestHasAuthorizationHeader({
      get(name: string) {
        return name === 'Authorization' ? 'Bearer secret' : undefined;
      }
    }),
    true
  );
});

test('returns false when authorization is absent', () => {
  assert.equal(
    requestHasAuthorizationHeader({
      'Content-Type': 'application/json'
    }),
    false
  );
});

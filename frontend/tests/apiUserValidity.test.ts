import test from 'node:test';
import assert from 'node:assert/strict';

import { API_USER_DEFAULT_VALID_DAYS } from '../src/utils/constants.ts';
import {
  createDefaultApiUserLifecycleFields,
  deriveApiUserExpiresAt,
  resolveApiUserValidDays,
} from '../src/utils/apiUserValidity.ts';

test('new api users default to no expiry', () => {
  assert.equal(API_USER_DEFAULT_VALID_DAYS, 0);

  const lifecycle = createDefaultApiUserLifecycleFields('2026-03-24T00:00:00.000Z');
  assert.equal(lifecycle.validDays, 0);
  assert.equal(lifecycle.expiresAt, undefined);
});

test('zero valid days is preserved and does not derive expires-at', () => {
  assert.equal(
    resolveApiUserValidDays({
      createdAt: '2026-03-24T00:00:00.000Z',
      validDays: 0,
    }),
    0
  );

  assert.equal(
    deriveApiUserExpiresAt({
      createdAt: '2026-03-24T00:00:00.000Z',
      validDays: 0,
    }),
    undefined
  );
});

test('positive valid days still derive expires-at', () => {
  assert.equal(
    resolveApiUserValidDays({
      createdAt: '2026-03-24T00:00:00.000Z',
      validDays: 7,
    }),
    7
  );

  assert.equal(
    deriveApiUserExpiresAt({
      createdAt: '2026-03-24T00:00:00.000Z',
      validDays: 7,
    }),
    '2026-03-31T00:00:00.000Z'
  );
});

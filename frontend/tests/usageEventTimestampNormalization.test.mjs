import test from 'node:test';
import assert from 'node:assert/strict';

import { normalizeUsageEventTimestampMs } from '../docker/usagePayloadSelection.mjs';

test('preserves millisecond precision for database Date timestamps', () => {
  const timestamp = new Date('2026-03-24T05:56:39.386Z');

  assert.equal(normalizeUsageEventTimestampMs(timestamp), 1774331799386);
});

test('normalizes ISO strings and numbers to the same event timestamp', () => {
  assert.equal(normalizeUsageEventTimestampMs('2026-03-24T05:56:39.386Z'), 1774331799386);
  assert.equal(normalizeUsageEventTimestampMs(1774331799386), 1774331799386);
});

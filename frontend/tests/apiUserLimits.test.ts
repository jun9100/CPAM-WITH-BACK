import test from 'node:test';
import assert from 'node:assert/strict';

import {
  applyApiUserQuotaLimitChange,
  createDefaultApiUserLimitFields,
} from '../src/utils/apiUserLimits.ts';
import {
  API_USER_LEGACY_DEFAULT_LIMIT_5H,
  API_USER_LEGACY_DEFAULT_LIMIT_TOTAL,
  API_USER_LEGACY_DEFAULT_LIMIT_WEEKLY,
  API_USER_LEGACY_DEFAULT_QUOTA_LIMIT,
} from '../src/utils/constants.ts';

test('new api users default every limit to zero', () => {
  assert.deepEqual(createDefaultApiUserLimitFields(), {
    quotaLimit: 0,
    limit5h: 0,
    limitWeekly: 0,
    limitTotal: 0,
  });
});

test('changing quota clears the legacy auto-filled limits', () => {
  const updated = applyApiUserQuotaLimitChange(
    {
      quotaLimit: API_USER_LEGACY_DEFAULT_QUOTA_LIMIT,
      limit5h: API_USER_LEGACY_DEFAULT_LIMIT_5H,
      limitWeekly: API_USER_LEGACY_DEFAULT_LIMIT_WEEKLY,
      limitTotal: API_USER_LEGACY_DEFAULT_LIMIT_TOTAL,
    },
    400000
  );

  assert.deepEqual(updated, {
    quotaLimit: 400000,
    limit5h: 0,
    limitWeekly: 0,
    limitTotal: 0,
  });
});

test('changing quota preserves custom limit windows', () => {
  const updated = applyApiUserQuotaLimitChange(
    {
      quotaLimit: API_USER_LEGACY_DEFAULT_QUOTA_LIMIT,
      limit5h: 1200,
      limitWeekly: 8000,
      limitTotal: 16000,
    },
    400000
  );

  assert.deepEqual(updated, {
    quotaLimit: 400000,
    limit5h: 1200,
    limitWeekly: 8000,
    limitTotal: 16000,
  });
});

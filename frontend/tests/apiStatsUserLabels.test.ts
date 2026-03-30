import test from 'node:test';
import assert from 'node:assert/strict';

import type { ApiManagedUser } from '../src/types/apiUser.ts';
import type { ApiStats } from '../src/utils/usage.ts';
import { annotateApiStatsWithUserLabels } from '../src/utils/usageApiUsers.ts';

test('annotates api stats with matching user remark', () => {
  const apiStats: ApiStats[] = [
    {
      endpoint: 'sk******EU',
      totalRequests: 4,
      successCount: 4,
      failureCount: 0,
      totalTokens: 120,
      totalCost: 0,
      models: {},
    },
  ];
  const users: ApiManagedUser[] = [
    {
      id: 'u1',
      name: 'MacBook',
      remark: '主力机',
      apiKey: 'sk-GaX4YwLHVHSxDvO0edRRwbEU',
      enabled: true,
      quotaMetric: 'tokens',
      quotaLimit: 0,
    },
  ];

  const [annotated] = annotateApiStatsWithUserLabels(apiStats, users);
  assert.equal(annotated.apiUserLabel, '主力机');
  assert.equal(annotated.displayEndpoint, 'sk******EU (主力机)');
});

test('falls back to user name when remark is empty', () => {
  const apiStats: ApiStats[] = [
    {
      endpoint: 'sk******EU',
      totalRequests: 1,
      successCount: 1,
      failureCount: 0,
      totalTokens: 32,
      totalCost: 0,
      models: {},
    },
  ];
  const users: ApiManagedUser[] = [
    {
      id: 'u1',
      name: 'sz',
      apiKey: 'sk-GaX4YwLHVHSxDvO0edRRwbEU',
      enabled: true,
      quotaMetric: 'tokens',
      quotaLimit: 0,
    },
  ];

  const [annotated] = annotateApiStatsWithUserLabels(apiStats, users);
  assert.equal(annotated.apiUserLabel, 'sz');
  assert.equal(annotated.displayEndpoint, 'sk******EU (sz)');
});

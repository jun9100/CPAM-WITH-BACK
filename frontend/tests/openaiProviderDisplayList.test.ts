import assert from 'node:assert/strict';
import test from 'node:test';

import { buildOpenAIProviderDisplayList } from '../src/components/providers/OpenAISection/openaiProviderDisplayList.ts';

test('sorts enabled providers before disabled providers, then by priority descending', () => {
  const result = buildOpenAIProviderDisplayList([
    {
      name: 'disabled-high',
      disabled: true,
      priority: 100,
      baseUrl: 'https://disabled-high.example.com',
      apiKeyEntries: [],
    },
    {
      name: 'enabled-low',
      disabled: false,
      priority: 10,
      baseUrl: 'https://enabled-low.example.com',
      apiKeyEntries: [],
    },
    {
      name: 'enabled-high',
      disabled: false,
      priority: 90,
      baseUrl: 'https://enabled-high.example.com',
      apiKeyEntries: [],
    },
  ]);

  assert.deepEqual(
    result.map((entry) => entry.item.name),
    ['enabled-high', 'enabled-low', 'disabled-high']
  );
});

test('treats missing priority as lower than numeric priority within the same enabled state', () => {
  const result = buildOpenAIProviderDisplayList([
    {
      name: 'enabled-none',
      baseUrl: 'https://enabled-none.example.com',
      apiKeyEntries: [],
    },
    {
      name: 'enabled-5',
      priority: 5,
      baseUrl: 'https://enabled-5.example.com',
      apiKeyEntries: [],
    },
    {
      name: 'enabled-1',
      priority: 1,
      baseUrl: 'https://enabled-1.example.com',
      apiKeyEntries: [],
    },
  ]);

  assert.deepEqual(
    result.map((entry) => entry.item.name),
    ['enabled-5', 'enabled-1', 'enabled-none']
  );
});

test('preserves original indexes after sorting so UI actions target the correct source item', () => {
  const result = buildOpenAIProviderDisplayList([
    {
      name: 'third',
      disabled: true,
      priority: 50,
      baseUrl: 'https://third.example.com',
      apiKeyEntries: [],
    },
    {
      name: 'first',
      disabled: false,
      priority: 20,
      baseUrl: 'https://first.example.com',
      apiKeyEntries: [],
    },
    {
      name: 'second',
      disabled: false,
      priority: 10,
      baseUrl: 'https://second.example.com',
      apiKeyEntries: [],
    },
  ]);

  assert.deepEqual(
    result.map(({ item, originalIndex }) => ({
      name: item.name,
      originalIndex,
    })),
    [
      { name: 'first', originalIndex: 1 },
      { name: 'second', originalIndex: 2 },
      { name: 'third', originalIndex: 0 },
    ]
  );
});

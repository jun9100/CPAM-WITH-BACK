import type { OpenAIProviderConfig } from '../../../types/provider.ts';

export interface OpenAIProviderDisplayEntry {
  item: OpenAIProviderConfig;
  originalIndex: number;
}

const getPrioritySortValue = (provider: OpenAIProviderConfig): number | null => {
  if (typeof provider.priority === 'number' && Number.isFinite(provider.priority)) {
    return provider.priority;
  }
  return null;
};

const compareOpenAIProviderDisplayEntries = (
  left: OpenAIProviderDisplayEntry,
  right: OpenAIProviderDisplayEntry
) => {
  const leftEnabled = left.item.disabled !== true;
  const rightEnabled = right.item.disabled !== true;
  if (leftEnabled !== rightEnabled) {
    return leftEnabled ? -1 : 1;
  }

  const leftPriority = getPrioritySortValue(left.item);
  const rightPriority = getPrioritySortValue(right.item);
  if (leftPriority === null && rightPriority !== null) return 1;
  if (leftPriority !== null && rightPriority === null) return -1;
  if (leftPriority !== null && rightPriority !== null && leftPriority !== rightPriority) {
    return rightPriority - leftPriority;
  }

  return left.originalIndex - right.originalIndex;
};

export function buildOpenAIProviderDisplayList(
  providers: OpenAIProviderConfig[]
): OpenAIProviderDisplayEntry[] {
  return providers
    .map((item, originalIndex) => ({ item, originalIndex }))
    .sort(compareOpenAIProviderDisplayEntries);
}

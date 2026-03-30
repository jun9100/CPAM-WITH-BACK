import type { ApiManagedUser } from '../types/apiUser.ts';
import type { ApiStats } from './usage.ts';
import { maskApiKey } from './format.ts';

const resolveApiUserLabel = (user: ApiManagedUser): string | undefined => {
  const remark = String(user.remark ?? user.notes ?? '').trim();
  if (remark) return remark;
  const name = String(user.name ?? '').trim();
  return name || undefined;
};

export const annotateApiStatsWithUserLabels = (
  apiStats: ApiStats[],
  users: ApiManagedUser[]
): ApiStats[] => {
  const labelsByEndpoint = new Map<string, string>();

  users.forEach((user) => {
    const apiKey = String(user.apiKey ?? '').trim();
    const label = resolveApiUserLabel(user);
    if (!apiKey || !label) return;
    labelsByEndpoint.set(maskApiKey(apiKey), label);
  });

  return apiStats.map((api) => {
    const label = labelsByEndpoint.get(api.endpoint);
    if (!label) {
      return {
        ...api,
        displayEndpoint: api.endpoint,
      };
    }

    return {
      ...api,
      apiUserLabel: label,
      displayEndpoint: `${api.endpoint} (${label})`,
    };
  });
};

export interface ReusableApiClientConfig {
  apiBase: string;
  managementKey: string;
}

type ApiClientConfigCandidate = Partial<ReusableApiClientConfig> | null | undefined;

export const resolveReusableApiClientConfig = (
  config: ApiClientConfigCandidate
): ReusableApiClientConfig | null => {
  const apiBase = typeof config?.apiBase === 'string' ? config.apiBase.trim() : '';
  const managementKey = typeof config?.managementKey === 'string' ? config.managementKey.trim() : '';

  if (!apiBase || !managementKey) {
    return null;
  }

  return {
    apiBase,
    managementKey
  };
};

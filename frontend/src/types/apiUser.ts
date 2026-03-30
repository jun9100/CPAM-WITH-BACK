export type ApiUserQuotaMetric = 'requests' | 'tokens';

export interface ApiManagedUser {
  id: string;
  name: string;
  remark?: string;
  apiKey: string;
  availableModels?: string[];
  enabled: boolean;
  quotaMetric: ApiUserQuotaMetric;
  quotaLimit: number;
  limit5h?: number;
  limitWeekly?: number;
  limitTotal?: number;
  validDays?: number;
  expiresAt?: string;
  notes?: string;
  createdAt?: string;
  updatedAt?: string;
}

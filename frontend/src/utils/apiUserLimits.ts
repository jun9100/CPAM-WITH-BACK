import type { ApiManagedUser } from '../types/apiUser.ts';
import {
  API_USER_DEFAULT_LIMIT_5H,
  API_USER_DEFAULT_LIMIT_TOTAL,
  API_USER_DEFAULT_LIMIT_WEEKLY,
  API_USER_DEFAULT_QUOTA_LIMIT,
  API_USER_LEGACY_DEFAULT_LIMIT_5H,
  API_USER_LEGACY_DEFAULT_LIMIT_TOTAL,
  API_USER_LEGACY_DEFAULT_LIMIT_WEEKLY,
  API_USER_LEGACY_DEFAULT_QUOTA_LIMIT,
} from './constants.ts';

type ApiUserLimitFields = Pick<ApiManagedUser, 'quotaLimit' | 'limit5h' | 'limitWeekly' | 'limitTotal'>;

const normalizeNonNegativeInteger = (value: unknown): number => {
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) return 0;
  return Math.floor(num);
};

export const createDefaultApiUserLimitFields = (): Required<ApiUserLimitFields> => ({
  quotaLimit: API_USER_DEFAULT_QUOTA_LIMIT,
  limit5h: API_USER_DEFAULT_LIMIT_5H,
  limitWeekly: API_USER_DEFAULT_LIMIT_WEEKLY,
  limitTotal: API_USER_DEFAULT_LIMIT_TOTAL,
});

export const hasLegacyAutoFilledApiUserLimits = (user: ApiUserLimitFields): boolean =>
  normalizeNonNegativeInteger(user.quotaLimit) === API_USER_LEGACY_DEFAULT_QUOTA_LIMIT &&
  normalizeNonNegativeInteger(user.limit5h) === API_USER_LEGACY_DEFAULT_LIMIT_5H &&
  normalizeNonNegativeInteger(user.limitWeekly) === API_USER_LEGACY_DEFAULT_LIMIT_WEEKLY &&
  normalizeNonNegativeInteger(user.limitTotal) === API_USER_LEGACY_DEFAULT_LIMIT_TOTAL;

export const applyApiUserQuotaLimitChange = <T extends ApiUserLimitFields>(user: T, nextQuotaLimit: number): T => {
  const quotaLimit = normalizeNonNegativeInteger(nextQuotaLimit);

  if (quotaLimit !== normalizeNonNegativeInteger(user.quotaLimit) && hasLegacyAutoFilledApiUserLimits(user)) {
    return {
      ...user,
      quotaLimit,
      limit5h: 0,
      limitWeekly: 0,
      limitTotal: 0,
    };
  }

  return {
    ...user,
    quotaLimit,
  };
};

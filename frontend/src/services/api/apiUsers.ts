import { parseDocument } from 'yaml';
import { apiKeysApi } from './apiKeys';
import { configFileApi } from './configFile';
import { apiClient } from './client';
import type { ApiManagedUser, ApiUserQuotaMetric } from '@/types';
import { API_USER_DEFAULT_QUOTA_LIMIT, API_USER_DEFAULT_QUOTA_METRIC } from '@/utils/constants';
import {
  deriveApiUserExpiresAt,
  resolveApiUserValidDays,
} from '@/utils/apiUserValidity';

const API_USER_SECTION_KEY = 'api-user-management';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const toNonNegativeInteger = (value: unknown, fallback: number) => {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  if (num < 0) return fallback;
  return Math.floor(num);
};

const normalizeNonNegativeInteger = (value: unknown): number | undefined => {
  const num = Number(value);
  if (!Number.isFinite(num)) return undefined;
  if (num < 0) return undefined;
  return Math.floor(num);
};

const normalizeStringArray = (value: unknown): string[] | undefined => {
  const source = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(/[\n,|]+/)
      : null;
  if (!source) return undefined;
  const result = Array.from(new Set(source.map((item) => String(item ?? '').trim()).filter(Boolean)));
  return result.length ? result : undefined;
};

const normalizeQuotaMetric = (value: unknown): ApiUserQuotaMetric =>
  value === 'requests' || value === 'tokens' ? value : API_USER_DEFAULT_QUOTA_METRIC;

const normalizeBoolean = (value: unknown, fallback: boolean) => {
  if (value === undefined || value === null) return fallback;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  if (typeof value === 'string') {
    const trimmed = value.trim().toLowerCase();
    if (['true', '1', 'yes', 'y', 'on'].includes(trimmed)) return true;
    if (['false', '0', 'no', 'n', 'off'].includes(trimmed)) return false;
  }
  return fallback;
};

const normalizeIsoDateTime = (value: unknown): string | undefined => {
  const text = String(value ?? '').trim();
  if (!text) return undefined;
  const parsed = Date.parse(text);
  if (!Number.isFinite(parsed)) return undefined;
  return new Date(parsed).toISOString();
};

const isExpired = (user: ApiManagedUser, nowMs = Date.now()) => {
  const expiresAt = normalizeIsoDateTime(user.expiresAt);
  if (!expiresAt) return false;
  const expiresAtMs = Date.parse(expiresAt);
  if (!Number.isFinite(expiresAtMs)) return false;
  return expiresAtMs <= nowMs;
};

const createLocalId = () => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `api-user-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
};

const normalizeApiManagedUser = (raw: unknown, index = 0): ApiManagedUser | null => {
  if (!isRecord(raw)) return null;

  const nameRaw = raw.name ?? raw.user ?? raw.username;
  const apiKeyRaw = raw['api-key'] ?? raw.apiKey ?? raw.key;
  const name = String(nameRaw ?? '').trim();
  const apiKey = String(apiKeyRaw ?? '').trim();
  if (!name || !apiKey) return null;

  const metricRaw = raw['quota-metric'] ?? raw.quotaMetric ?? raw.metric;
  const quotaRaw = raw['quota-limit'] ?? raw.quotaLimit ?? raw.limit;
  const limit5hRaw = raw['limit-5h'] ?? raw.limit5h;
  const limitWeeklyRaw = raw['limit-weekly'] ?? raw.limitWeekly ?? raw['limit-week'];
  const limitTotalRaw = raw['limit-total'] ?? raw.limitTotal;
  const availableModelsRaw =
    raw['available-models'] ?? raw.availableModels ?? raw['allowed-models'] ?? raw.allowedModels ?? raw.models;
  const remarkRaw = raw.remark ?? raw.notes ?? raw['remark-name'];
  const idRaw = raw.id;
  const createdAtRaw = raw['created-at'] ?? raw.createdAt;
  const updatedAtRaw = raw['updated-at'] ?? raw.updatedAt;
  const validDaysRaw = raw['valid-days'] ?? raw.validDays;
  const expiresAtRaw = raw['expires-at'] ?? raw.expiresAt ?? raw['expired-at'];

  const createdAt = normalizeIsoDateTime(createdAtRaw);
  const normalizedExpiresAt = normalizeIsoDateTime(expiresAtRaw);
  const validDays = resolveApiUserValidDays({
    createdAt,
    validDays: validDaysRaw,
    expiresAt: expiresAtRaw,
  });
  const expiresAt = deriveApiUserExpiresAt({
    createdAt,
    validDays,
    expiresAt: normalizedExpiresAt,
  });
  const remark = String(remarkRaw ?? '').trim() || undefined;

  return {
    id: String(idRaw ?? '').trim() || `api-user-${index + 1}`,
    name,
    remark,
    apiKey,
    enabled: normalizeBoolean(raw.enabled, true),
    availableModels: normalizeStringArray(availableModelsRaw),
    quotaMetric: normalizeQuotaMetric(metricRaw),
    quotaLimit: toNonNegativeInteger(quotaRaw, API_USER_DEFAULT_QUOTA_LIMIT),
    limit5h: normalizeNonNegativeInteger(limit5hRaw),
    limitWeekly: normalizeNonNegativeInteger(limitWeeklyRaw),
    limitTotal: normalizeNonNegativeInteger(limitTotalRaw),
    validDays,
    expiresAt,
    notes: remark,
    createdAt,
    updatedAt: normalizeIsoDateTime(updatedAtRaw),
  };
};

const dedupeAndNormalizeUsers = (users: ApiManagedUser[]): ApiManagedUser[] => {
  const seenIds = new Set<string>();
  const seenKeys = new Set<string>();
  const deduped: ApiManagedUser[] = [];

  users.forEach((user) => {
    const name = user.name.trim();
    const apiKey = user.apiKey.trim();
    if (!name || !apiKey) return;
    if (seenKeys.has(apiKey)) return;

    const idCandidate = user.id.trim() || createLocalId();
    const id = seenIds.has(idCandidate) ? createLocalId() : idCandidate;
    seenIds.add(id);
    seenKeys.add(apiKey);

    const createdAt = normalizeIsoDateTime(user.createdAt);
    const validDays = resolveApiUserValidDays({
      createdAt,
      validDays: user.validDays,
      expiresAt: user.expiresAt,
    });
    const expiresAt = deriveApiUserExpiresAt({
      createdAt,
      validDays,
      expiresAt: user.expiresAt,
    });
    const remark = (user.remark ?? user.notes ?? '').trim() || undefined;

    deduped.push({
      ...user,
      id,
      name,
      apiKey,
      remark,
      quotaMetric: normalizeQuotaMetric(user.quotaMetric),
      quotaLimit: toNonNegativeInteger(user.quotaLimit, API_USER_DEFAULT_QUOTA_LIMIT),
      availableModels: normalizeStringArray(user.availableModels),
      limit5h: normalizeNonNegativeInteger(user.limit5h),
      limitWeekly: normalizeNonNegativeInteger(user.limitWeekly),
      limitTotal: normalizeNonNegativeInteger(user.limitTotal),
      enabled: Boolean(user.enabled),
      validDays,
      expiresAt,
      notes: remark,
      createdAt,
      updatedAt: normalizeIsoDateTime(user.updatedAt),
    });
  });

  return deduped;
};

const parseUsersFromYaml = (yamlContent: string): ApiManagedUser[] => {
  const document = parseDocument(yamlContent || '{}');
  if (document.errors.length) {
    throw new Error(document.errors[0]?.message ?? 'config.yaml parse failed');
  }

  const root = document.toJS() as unknown;
  if (!isRecord(root)) return [];

  const sectionRaw = root[API_USER_SECTION_KEY];
  const section = isRecord(sectionRaw) ? sectionRaw : null;
  const usersRaw = section?.users;
  const list = Array.isArray(usersRaw) ? usersRaw : [];
  const normalized = list
    .map((item, index) => normalizeApiManagedUser(item, index))
    .filter(Boolean) as ApiManagedUser[];
  return dedupeAndNormalizeUsers(normalized);
};

const buildApiUserSectionPayload = (users: ApiManagedUser[]) => {
  const now = new Date().toISOString();
  return {
    version: 2,
    'updated-at': now,
    users: users.map((user) => ({
      id: user.id,
      name: user.name,
      remark: user.remark || undefined,
      'api-key': user.apiKey,
      enabled: user.enabled,
      'available-models': normalizeStringArray(user.availableModels),
      'quota-metric': user.quotaMetric,
      'quota-limit': user.quotaLimit,
      'limit-5h': user.limit5h,
      'limit-weekly': user.limitWeekly,
      'limit-total': user.limitTotal,
      'valid-days': user.validDays,
      'expires-at': user.expiresAt || undefined,
      notes: user.remark || user.notes || undefined,
      'created-at': user.createdAt || now,
      'updated-at': now,
    })),
  };
};

const serializeYamlWithUsers = (currentYaml: string, users: ApiManagedUser[]) => {
  const document = parseDocument(currentYaml || '{}');
  if (document.errors.length) {
    throw new Error(document.errors[0]?.message ?? 'config.yaml parse failed');
  }
  document.set(API_USER_SECTION_KEY, buildApiUserSectionPayload(users));
  return document.toString({ indent: 2, lineWidth: 120, minContentWidth: 0 });
};

const getEnabledApiKeys = (users: ApiManagedUser[]): string[] => {
  const enabled = users
    .filter((user) => user.enabled && !isExpired(user))
    .map((user) => user.apiKey.trim())
    .filter(Boolean);
  return Array.from(new Set(enabled));
};

export interface SaveApiUsersResult {
  users: ApiManagedUser[];
  syncedApiKeys: string[];
}

export interface ListApiUsersResult {
  users: ApiManagedUser[];
  syncedApiKeys: string[];
}

const isApiStatusError = (error: unknown, status: number) =>
  Boolean(error && typeof error === 'object' && 'status' in error && (error as { status?: number }).status === status);

const parseCustomUsersPayload = (payload: unknown): ListApiUsersResult => {
  const root = isRecord(payload) ? payload : {};
  const usersRaw = Array.isArray(root.users) ? root.users : [];
  const syncedApiKeysRaw = Array.isArray(root.syncedApiKeys) ? root.syncedApiKeys : [];
  const users = usersRaw
    .map((item, index) => normalizeApiManagedUser(item, index))
    .filter(Boolean) as ApiManagedUser[];
  return {
    users: dedupeAndNormalizeUsers(users),
    syncedApiKeys: Array.from(new Set(syncedApiKeysRaw.map((item) => String(item ?? '').trim()).filter(Boolean))),
  };
};

export const apiUsersApi = {
  async listWithMeta(): Promise<ListApiUsersResult> {
    try {
      const payload = await apiClient.get<unknown>('/api-user-management/users');
      return parseCustomUsersPayload(payload);
    } catch (error) {
      if (!isApiStatusError(error, 404)) {
        throw error;
      }
    }

    const yaml = await configFileApi.fetchConfigYaml();
    const users = parseUsersFromYaml(yaml);
    const syncedApiKeys = await apiKeysApi.list();
    return { users, syncedApiKeys };
  },

  async list(): Promise<ApiManagedUser[]> {
    const result = await this.listWithMeta();
    return result.users;
  },

  async save(users: ApiManagedUser[]): Promise<SaveApiUsersResult> {
    const now = new Date().toISOString();
    const normalized = dedupeAndNormalizeUsers(users).map((user) => {
      const createdAt = normalizeIsoDateTime(user.createdAt) ?? now;
      const validDays = resolveApiUserValidDays({
        createdAt,
        validDays: user.validDays,
        expiresAt: user.expiresAt,
      });
      const expiresAt = deriveApiUserExpiresAt({
        createdAt,
        validDays,
        expiresAt: user.expiresAt,
      });
      const remark = (user.remark ?? user.notes ?? '').trim() || undefined;

      return {
        ...user,
        id: user.id || createLocalId(),
        name: user.name.trim(),
        remark,
        notes: remark,
        apiKey: user.apiKey.trim(),
        availableModels: normalizeStringArray(user.availableModels),
        limit5h: normalizeNonNegativeInteger(user.limit5h),
        limitWeekly: normalizeNonNegativeInteger(user.limitWeekly),
        limitTotal: normalizeNonNegativeInteger(user.limitTotal),
        validDays,
        expiresAt,
        createdAt,
        updatedAt: now,
      };
    });

    const syncedApiKeys = getEnabledApiKeys(normalized);
    try {
      const payload = await apiClient.put<unknown>('/api-user-management/users', { users: normalized });
      return parseCustomUsersPayload(payload);
    } catch (error) {
      if (!isApiStatusError(error, 404)) {
        throw error;
      }
    }

    const currentYaml = await configFileApi.fetchConfigYaml();
    const nextYaml = serializeYamlWithUsers(currentYaml, normalized);
    await configFileApi.saveConfigYaml(nextYaml);
    await apiKeysApi.replace(syncedApiKeys);

    return {
      users: normalized,
      syncedApiKeys,
    };
  },
};

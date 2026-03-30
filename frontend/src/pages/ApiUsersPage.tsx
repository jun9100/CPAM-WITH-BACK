import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { Select } from '@/components/ui/Select';
import { useHeaderRefresh } from '@/hooks/useHeaderRefresh';
import { apiUsersApi } from '@/services/api';
import { apiClient } from '@/services/api/client';
import { downloadBlob } from '@/utils/download';
import { applyApiUserQuotaLimitChange, createDefaultApiUserLimitFields } from '@/utils/apiUserLimits';
import {
  createDefaultApiUserLifecycleFields,
  deriveApiUserExpiresAt,
  normalizeApiUserValidDays,
  resolveApiUserValidDays,
} from '@/utils/apiUserValidity';
import {
  API_USER_DEFAULT_QUOTA_METRIC,
} from '@/utils/constants';
import {
  useAuthStore,
  useConfigStore,
  useModelsStore,
  useNotificationStore,
  useUsageStatsStore,
  USAGE_STATS_STALE_TIME_MS,
} from '@/stores';
import { buildCandidateUsageSourceIds, extractTotalTokens } from '@/utils/usage';
import type { ApiManagedUser, ApiUserQuotaMetric } from '@/types';
import type { Config } from '@/types';
import { normalizeModelIdentity, type ModelInfo } from '@/utils/models';
import styles from './ApiUsersPage.module.scss';

type UsageRange = '24h' | '7d' | '30d' | 'all';
type UserLifecycleStatus = 'disabled' | 'active' | 'expiring' | 'expired';
type LifecycleFilter = 'all' | UserLifecycleStatus;

interface UserUsageSnapshot {
  requests: number;
  tokens: number;
  success: number;
  failure: number;
  lastTimestamp: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;
const EXPIRING_SOON_MS = 3 * DAY_MS;
const REMINDER_DAYS = 3;

const USAGE_RANGE_WINDOW_MS: Record<Exclude<UsageRange, 'all'>, number> = {
  '24h': 24 * 60 * 60 * 1000,
  '7d': 7 * 24 * 60 * 60 * 1000,
  '30d': 30 * 24 * 60 * 60 * 1000,
};

const createLocalId = () => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `api-user-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
};

const generateSecureApiKey = () => {
  const charset = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = new Uint8Array(24);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let index = 0; index < bytes.length; index += 1) {
      bytes[index] = Math.floor(Math.random() * 256);
    }
  }
  return `sk-${Array.from(bytes, (b) => charset[b % charset.length]).join('')}`;
};

const normalizeModelNames = (value: unknown): string[] | undefined => {
  const source = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(/[\n,|]+/)
      : null;
  if (!source) return undefined;
  const list = Array.from(
    new Set(
      source
        .map((item) => String(item ?? '').trim())
        .filter(Boolean)
    )
  );
  return list.length ? list : undefined;
};

const buildModelOptionsFromConfig = (config: Config | null): ModelInfo[] => {
  if (!config) return [];
  const seen = new Set<string>();
  const options: ModelInfo[] = [];

  const pushModel = (nameRaw: unknown, aliasRaw?: unknown) => {
    const name = String(nameRaw ?? '').trim();
    if (!name) return;
    const key = normalizeModelIdentity(name);
    if (seen.has(key)) return;
    seen.add(key);
    const alias = String(aliasRaw ?? '').trim();
    options.push({ name, alias: alias && alias !== name ? alias : undefined });
  };

  const appendModels = (models: Array<{ name: string; alias?: string }> | undefined) => {
    if (!Array.isArray(models)) return;
    models.forEach((item) => pushModel(item?.name, item?.alias));
  };

  config.geminiApiKeys?.forEach((entry) => appendModels(entry.models));
  config.codexApiKeys?.forEach((entry) => appendModels(entry.models));
  config.claudeApiKeys?.forEach((entry) => appendModels(entry.models));
  config.vertexApiKeys?.forEach((entry) => appendModels(entry.models));
  config.openaiCompatibility?.forEach((entry) => appendModels(entry.models));

  options.sort((a, b) => a.name.localeCompare(b.name));
  return options;
};

const mergeModelOptions = (...groups: Array<ModelInfo[] | undefined>): ModelInfo[] => {
  const map = new Map<string, ModelInfo>();
  groups.forEach((group) => {
    group?.forEach((item) => {
      const name = String(item?.name ?? '').trim();
      if (!name || map.has(name.toLowerCase())) return;
      map.set(name.toLowerCase(), { ...item, name });
    });
  });
  const values = Array.from(map.values());
  values.sort((a, b) => a.name.localeCompare(b.name));
  return values;
};

const normalizeIsoDateTime = (value: unknown): string | undefined => {
  const text = String(value ?? '').trim();
  if (!text) return undefined;
  const parsed = Date.parse(text);
  if (!Number.isFinite(parsed)) return undefined;
  return new Date(parsed).toISOString();
};

const normalizeNonNegativeInt = (value: unknown): number | undefined => {
  const num = Number(value);
  if (!Number.isFinite(num)) return undefined;
  if (num < 0) return undefined;
  return Math.floor(num);
};

const formatDateTime = (value?: string) => {
  if (!value) return '-';
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return '-';
  return new Date(ms).toLocaleString();
};

const toDateTimeLocalValue = (value?: string) => {
  if (!value) return '';
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return '';
  const date = new Date(ms);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${year}-${month}-${day}T${hours}:${minutes}`;
};

const parseDateTimeLocalValue = (value: string): string | undefined => {
  const text = value.trim();
  if (!text) return undefined;
  const parsed = Date.parse(text);
  if (!Number.isFinite(parsed)) return undefined;
  return new Date(parsed).toISOString();
};

const getUserLifecycleStatus = (user: ApiManagedUser, nowMs = Date.now()): UserLifecycleStatus => {
  if (!user.enabled) return 'disabled';

  const expiresAt = normalizeIsoDateTime(user.expiresAt);
  if (!expiresAt) return 'active';

  const expiresAtMs = Date.parse(expiresAt);
  if (!Number.isFinite(expiresAtMs)) return 'active';
  if (expiresAtMs <= nowMs) return 'expired';
  if (expiresAtMs - nowMs <= EXPIRING_SOON_MS) return 'expiring';
  return 'active';
};

const lifecycleFilterMatched = (user: ApiManagedUser, filter: LifecycleFilter): boolean => {
  if (filter === 'all') return true;
  return getUserLifecycleStatus(user) === filter;
};

const escapeCsvValue = (value: string | number | boolean | undefined) => {
  const text = String(value ?? '');
  if (!text.includes(',') && !text.includes('"') && !text.includes('\n')) return text;
  return `"${text.replace(/"/g, '""')}"`;
};

const createExportFilename = (base: string, extension: 'csv' | 'json') => {
  const now = new Date();
  const yyyy = String(now.getFullYear());
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  const hh = String(now.getHours()).padStart(2, '0');
  const min = String(now.getMinutes()).padStart(2, '0');
  return `${base}-${yyyy}${mm}${dd}-${hh}${min}.${extension}`;
};

const createEmptyUser = (index: number): ApiManagedUser => {
  const createdAt = new Date().toISOString();
  return {
    id: createLocalId(),
    name: `User-${index}`,
    remark: '',
    apiKey: generateSecureApiKey(),
    availableModels: undefined,
    enabled: true,
    quotaMetric: API_USER_DEFAULT_QUOTA_METRIC,
    ...createDefaultApiUserLimitFields(),
    ...createDefaultApiUserLifecycleFields(createdAt),
    createdAt,
    notes: '',
  };
};

const normalizeUserForUi = (user: ApiManagedUser): ApiManagedUser => {
  const createdAt = normalizeIsoDateTime(user.createdAt) ?? new Date().toISOString();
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
  const remark = (user.remark ?? user.notes ?? '').trim();
  const limit5h = normalizeNonNegativeInt(user.limit5h);
  const limitWeekly = normalizeNonNegativeInt(user.limitWeekly);
  const limitTotal = normalizeNonNegativeInt(user.limitTotal);
  const availableModels = normalizeModelNames(user.availableModels);

  return {
    ...user,
    id: user.id || createLocalId(),
    name: user.name.trim(),
    apiKey: user.apiKey.trim(),
    remark,
    notes: remark,
    availableModels,
    limit5h,
    limitWeekly,
    limitTotal,
    validDays,
    expiresAt,
    createdAt,
  };
};

const normalizeUsersForComparison = (users: ApiManagedUser[]): string =>
  JSON.stringify(
    users.map((user) => ({
      id: user.id,
      name: user.name.trim(),
      remark: (user.remark ?? user.notes ?? '').trim(),
      apiKey: user.apiKey.trim(),
      enabled: Boolean(user.enabled),
      quotaMetric: user.quotaMetric,
      quotaLimit: Number(user.quotaLimit) || 0,
      limit5h: normalizeNonNegativeInt(user.limit5h) ?? 0,
      limitWeekly: normalizeNonNegativeInt(user.limitWeekly) ?? 0,
      limitTotal: normalizeNonNegativeInt(user.limitTotal) ?? 0,
      availableModels: normalizeModelNames(user.availableModels) ?? [],
      validDays:
        resolveApiUserValidDays({
          createdAt: user.createdAt,
          validDays: user.validDays,
          expiresAt: user.expiresAt,
        }) ?? 0,
      expiresAt: normalizeIsoDateTime(user.expiresAt) || '',
      createdAt: normalizeIsoDateTime(user.createdAt) || '',
    }))
  );

const getErrorMessage = (error: unknown) =>
  error instanceof Error ? error.message : typeof error === 'string' ? error : '';

const sumSnapshot = (target: UserUsageSnapshot, source: UserUsageSnapshot) => {
  target.requests += source.requests;
  target.tokens += source.tokens;
  target.success += source.success;
  target.failure += source.failure;
  target.lastTimestamp = Math.max(target.lastTimestamp, source.lastTimestamp);
};

const createEmptyUsageSnapshot = (): UserUsageSnapshot => ({
  requests: 0,
  tokens: 0,
  success: 0,
  failure: 0,
  lastTimestamp: 0,
});

const getUsageMetricValue = (user: ApiManagedUser, usage: UserUsageSnapshot): number =>
  user.quotaMetric === 'tokens' ? usage.tokens : usage.requests;

const resolveDetailTimestamp = (detail: { __timestampMs?: number; timestamp: string }): number => {
  if (typeof detail.__timestampMs === 'number' && Number.isFinite(detail.__timestampMs)) {
    return detail.__timestampMs;
  }
  return Date.parse(detail.timestamp);
};

const buildSourceUsageMapFromDetails = (
  details: Array<{
    source: string;
    __apiKey?: string;
    failed: boolean;
    timestamp: string;
    __timestampMs?: number;
    tokens: { total_tokens: number };
  }>
) => {
  const map = new Map<string, UserUsageSnapshot>();
  details.forEach((detail) => {
    const source = detail.__apiKey || detail.source;
    if (!source) return;
    const snapshot = map.get(source) ?? createEmptyUsageSnapshot();
    snapshot.requests += 1;
    snapshot.tokens += extractTotalTokens(detail);
    if (detail.failed) {
      snapshot.failure += 1;
    } else {
      snapshot.success += 1;
    }
    const timestamp = resolveDetailTimestamp(detail);
    if (Number.isFinite(timestamp)) {
      snapshot.lastTimestamp = Math.max(snapshot.lastTimestamp, timestamp);
    }
    map.set(source, snapshot);
  });
  return map;
};

const buildUsageByUserMapFromSource = (
  users: ApiManagedUser[],
  mapBySource: Map<string, UserUsageSnapshot>
) => {
  const result = new Map<string, UserUsageSnapshot>();
  users.forEach((user) => {
    const aggregate = createEmptyUsageSnapshot();
    const candidateIds = buildCandidateUsageSourceIds({ apiKey: user.apiKey });
    candidateIds.forEach((candidateId) => {
      const sourceSnapshot = mapBySource.get(candidateId);
      if (sourceSnapshot) {
        sumSnapshot(aggregate, sourceSnapshot);
      }
    });
    result.set(user.id, aggregate);
  });
  return result;
};

export function ApiUsersPage() {
  const { t } = useTranslation();
  const showNotification = useNotificationStore((state) => state.showNotification);
  const showConfirmation = useNotificationStore((state) => state.showConfirmation);
  const authHydrated = useAuthStore((state) => state.hydrated);
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const connectionStatus = useAuthStore((state) => state.connectionStatus);
  const apiBase = useAuthStore((state) => state.apiBase);
  const managementKey = useAuthStore((state) => state.managementKey);
  const configFromStore = useConfigStore((state) => state.config);
  const fetchConfig = useConfigStore((state) => state.fetchConfig);
  const availableModels = useModelsStore((state) => state.models);
  const modelsLoading = useModelsStore((state) => state.loading);
  const fetchModelsFromStore = useModelsStore((state) => state.fetchModels);

  const usageDetails = useUsageStatsStore((state) => state.usageDetails);
  const usageLoading = useUsageStatsStore((state) => state.loading);
  const usageError = useUsageStatsStore((state) => state.error);
  const usageLastRefreshedAt = useUsageStatsStore((state) => state.lastRefreshedAt);
  const loadUsageStats = useUsageStatsStore((state) => state.loadUsageStats);

  const [users, setUsers] = useState<ApiManagedUser[]>([]);
  const [savedSnapshot, setSavedSnapshot] = useState('[]');
  const [knownApiKeys, setKnownApiKeys] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState('');
  const [usageRange, setUsageRange] = useState<UsageRange>('24h');
  const [lifecycleFilter, setLifecycleFilter] = useState<LifecycleFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedUserIds, setSelectedUserIds] = useState<string[]>([]);
  const [showExpiringReminder, setShowExpiringReminder] = useState(true);
  const [modelPickerUserId, setModelPickerUserId] = useState<string | null>(null);
  const [modelPickerSearch, setModelPickerSearch] = useState('');
  const [modelPickerSelection, setModelPickerSelection] = useState<Set<string>>(new Set());
  const [modelPickerError, setModelPickerError] = useState('');
  const autoDisabledSnapshotRef = useRef('');

  const isConnected = connectionStatus === 'connected';
  const authReady = authHydrated && isAuthenticated && isConnected && Boolean(apiBase) && Boolean(managementKey);
  const dirty = useMemo(
    () => normalizeUsersForComparison(users) !== savedSnapshot,
    [savedSnapshot, users]
  );

  const usageRangeOptions = useMemo(
    () => [
      { value: '24h', label: t('api_user_management.range_24h', { defaultValue: '最近 24 小时' }) },
      { value: '7d', label: t('api_user_management.range_7d', { defaultValue: '最近 7 天' }) },
      { value: '30d', label: t('api_user_management.range_30d', { defaultValue: '最近 30 天' }) },
      { value: 'all', label: t('api_user_management.range_all', { defaultValue: '全部时间' }) },
    ],
    [t]
  );

  const lifecycleFilterOptions = useMemo(
    () => [
      { value: 'all', label: t('api_user_management.filter_all', { defaultValue: '全部状态' }) },
      { value: 'active', label: t('api_user_management.status_active', { defaultValue: '正常' }) },
      { value: 'expiring', label: t('api_user_management.status_expiring', { defaultValue: '即将过期' }) },
      { value: 'expired', label: t('api_user_management.status_expired', { defaultValue: '已过期' }) },
      { value: 'disabled', label: t('api_user_management.status_disabled', { defaultValue: '已禁用' }) },
    ],
    [t]
  );

  const quotaMetricOptions = useMemo(
    () => [
      {
        value: 'requests',
        label: t('api_user_management.metric_requests', { defaultValue: '按请求数' }),
      },
      {
        value: 'tokens',
        label: t('api_user_management.metric_tokens', { defaultValue: '按 Token 数' }),
      },
    ],
    [t]
  );

  const loadPageData = useCallback(async () => {
    if (!authReady) {
      setLoading(true);
      return;
    }

    const clientConfig = apiClient.getConfig();
    const resolvedApiBase = apiBase || clientConfig.apiBase || '';
    const resolvedManagementKey = managementKey || clientConfig.managementKey || '';

    if (!resolvedApiBase || !resolvedManagementKey) {
      const message = 'missing management key';
      setError(message);
      setLoading(false);
      showNotification(
        `${t('api_user_management.load_failed', { defaultValue: '加载用户配置失败' })}: ${message}`,
        'warning'
      );
      return;
    }

    apiClient.setConfig({ apiBase: resolvedApiBase, managementKey: resolvedManagementKey });
    setLoading(true);
    setError('');

    const [usersResult, usageResult] = await Promise.allSettled([
      apiUsersApi.listWithMeta(),
      loadUsageStats({ staleTimeMs: USAGE_STATS_STALE_TIME_MS }),
    ]);

    if (usersResult.status === 'fulfilled') {
      const normalizedUsers = usersResult.value.users.map(normalizeUserForUi);
      setUsers(normalizedUsers);
      setKnownApiKeys(usersResult.value.syncedApiKeys);
      setSavedSnapshot(normalizeUsersForComparison(normalizedUsers));
      setSelectedUserIds([]);
    } else {
      const message = getErrorMessage(usersResult.reason);
      setError(message || t('api_user_management.load_failed', { defaultValue: '加载用户配置失败' }));
    }

    if (usageResult.status === 'rejected') {
      const message = getErrorMessage(usageResult.reason);
      if (message) {
        showNotification(
          `${t('api_user_management.usage_load_warn', { defaultValue: '用量数据加载失败' })}: ${message}`,
          'warning'
        );
      }
    }

    setLoading(false);
  }, [apiBase, authReady, managementKey, loadUsageStats, showNotification, t]);

  useEffect(() => {
    if (!authReady) return;
    void loadPageData();
  }, [authReady, loadPageData]);

  useHeaderRefresh(loadPageData);

  useEffect(() => {
    if (!users.length) return;

    const targets = users.filter((user) => user.enabled && getUserLifecycleStatus(user) === 'expired');
    if (!targets.length) {
      autoDisabledSnapshotRef.current = '';
      return;
    }

    const snapshot = targets
      .map((user) => user.id)
      .sort((a, b) => a.localeCompare(b))
      .join(',');

    if (autoDisabledSnapshotRef.current === snapshot) return;
    autoDisabledSnapshotRef.current = snapshot;

    const targetSet = new Set(targets.map((user) => user.id));
    setUsers((prev) =>
      prev.map((user) =>
        targetSet.has(user.id)
          ? {
              ...user,
              enabled: false,
            }
          : user
      )
    );

    showNotification(
      t('api_user_management.auto_disabled_expired', {
        defaultValue: '检测到 {{count}} 个已过期用户，已自动设为禁用，请保存以同步。',
        count: targets.length,
      }),
      'warning'
    );
  }, [showNotification, t, users]);

  useEffect(() => {
    setSelectedUserIds((prev) => prev.filter((id) => users.some((user) => user.id === id)));
  }, [users]);

  useEffect(() => {
    if (!modelPickerUserId) return;
    if (users.some((user) => user.id === modelPickerUserId)) return;
    setModelPickerUserId(null);
    setModelPickerSearch('');
    setModelPickerSelection(new Set());
    setModelPickerError('');
  }, [modelPickerUserId, users]);

  const filteredDetails = useMemo(() => {
    if (usageRange === 'all') return usageDetails;
    const windowMs = USAGE_RANGE_WINDOW_MS[usageRange];
    const now = Date.now();
    const start = now - windowMs;
    return usageDetails.filter((detail) => {
      const timestamp =
        typeof detail.__timestampMs === 'number' && Number.isFinite(detail.__timestampMs)
          ? detail.__timestampMs
          : Date.parse(detail.timestamp);
      return Number.isFinite(timestamp) && timestamp >= start && timestamp <= now;
    });
  }, [usageDetails, usageRange]);

  const recent5hDetails = useMemo(() => {
    const now = Date.now();
    const start = now - 5 * 60 * 60 * 1000;
    return usageDetails.filter((detail) => {
      const timestamp =
        typeof detail.__timestampMs === 'number' && Number.isFinite(detail.__timestampMs)
          ? detail.__timestampMs
          : Date.parse(detail.timestamp);
      return Number.isFinite(timestamp) && timestamp >= start && timestamp <= now;
    });
  }, [usageDetails]);

  const recentWeeklyDetails = useMemo(() => {
    const now = Date.now();
    const start = now - WEEK_MS;
    return usageDetails.filter((detail) => {
      const timestamp =
        typeof detail.__timestampMs === 'number' && Number.isFinite(detail.__timestampMs)
          ? detail.__timestampMs
          : Date.parse(detail.timestamp);
      return Number.isFinite(timestamp) && timestamp >= start && timestamp <= now;
    });
  }, [usageDetails]);

  const sourceUsageMap = useMemo(
    () => buildSourceUsageMapFromDetails(filteredDetails),
    [filteredDetails]
  );
  const sourceUsageMap5h = useMemo(
    () => buildSourceUsageMapFromDetails(recent5hDetails),
    [recent5hDetails]
  );
  const sourceUsageMapWeekly = useMemo(
    () => buildSourceUsageMapFromDetails(recentWeeklyDetails),
    [recentWeeklyDetails]
  );
  const sourceUsageMapAll = useMemo(
    () => buildSourceUsageMapFromDetails(usageDetails),
    [usageDetails]
  );

  const usageByUserId = useMemo(
    () => buildUsageByUserMapFromSource(users, sourceUsageMap),
    [sourceUsageMap, users]
  );
  const usageByUserId5h = useMemo(
    () => buildUsageByUserMapFromSource(users, sourceUsageMap5h),
    [sourceUsageMap5h, users]
  );
  const usageByUserIdWeekly = useMemo(
    () => buildUsageByUserMapFromSource(users, sourceUsageMapWeekly),
    [sourceUsageMapWeekly, users]
  );
  const usageByUserIdAll = useMemo(
    () => buildUsageByUserMapFromSource(users, sourceUsageMapAll),
    [sourceUsageMapAll, users]
  );

  const managedEnabledApiKeys = useMemo(
    () =>
      Array.from(
        new Set(
          users
            .filter((user) => {
              const status = getUserLifecycleStatus(user);
              return user.enabled && status !== 'expired';
            })
            .map((user) => user.apiKey.trim())
            .filter(Boolean)
        )
      ),
    [users]
  );

  const unmanagedApiKeys = useMemo(() => {
    const managedSet = new Set(managedEnabledApiKeys);
    return knownApiKeys.filter((key) => !managedSet.has(key));
  }, [knownApiKeys, managedEnabledApiKeys]);

  const modelPickerUser = useMemo(
    () => users.find((user) => user.id === modelPickerUserId) ?? null,
    [modelPickerUserId, users]
  );

  const modelOptions = useMemo(() => {
    const map = new Map<string, ModelInfo>();
    availableModels.forEach((item) => {
      const name = String(item.name ?? '').trim();
      if (!name) return;
      const key = normalizeModelIdentity(name);
      if (!key || map.has(key)) return;
      map.set(key, { ...item, name });
    });
    const values = Array.from(map.values());
    values.sort((a, b) => a.name.localeCompare(b.name));
    return values;
  }, [availableModels]);

  const filteredModelOptions = useMemo(() => {
    const keyword = modelPickerSearch.trim().toLowerCase();
    if (!keyword) return modelOptions;
    return modelOptions.filter((item) => {
      const haystack = `${item.name} ${item.alias ?? ''} ${item.description ?? ''}`.toLowerCase();
      return haystack.includes(keyword);
    });
  }, [modelOptions, modelPickerSearch]);

  const filteredUsers = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();

    return users.filter((user) => {
      if (!lifecycleFilterMatched(user, lifecycleFilter)) return false;
      if (!query) return true;

      const searchText = [user.name, user.remark ?? user.notes ?? '', user.apiKey, ...(user.availableModels ?? [])]
        .join('\n')
        .toLowerCase();
      return searchText.includes(query);
    });
  }, [lifecycleFilter, searchQuery, users]);

  const selectedIdSet = useMemo(() => new Set(selectedUserIds), [selectedUserIds]);

  const selectedUsers = useMemo(
    () => users.filter((user) => selectedIdSet.has(user.id)),
    [selectedIdSet, users]
  );

  const expiringSoonUsers = useMemo(
    () => users.filter((user) => getUserLifecycleStatus(user) === 'expiring'),
    [users]
  );

  const allFilteredSelected = useMemo(
    () => filteredUsers.length > 0 && filteredUsers.every((user) => selectedIdSet.has(user.id)),
    [filteredUsers, selectedIdSet]
  );

  const hasActiveFilter = lifecycleFilter !== 'all' || searchQuery.trim().length > 0;

  const exceededUsersCount = useMemo(() => {
    let exceeded = 0;
    users.forEach((user) => {
      const usage = usageByUserId.get(user.id);
      if (!usage || user.quotaLimit <= 0) return;
      const used = user.quotaMetric === 'tokens' ? usage.tokens : usage.requests;
      if (used > user.quotaLimit) {
        exceeded += 1;
      }
    });
    return exceeded;
  }, [usageByUserId, users]);

  const expiredUsersCount = useMemo(
    () => users.filter((user) => getUserLifecycleStatus(user) === 'expired').length,
    [users]
  );

  const totalUsageRequests = useMemo(
    () => users.reduce((sum, user) => sum + (usageByUserId.get(user.id)?.requests ?? 0), 0),
    [usageByUserId, users]
  );
  const totalUsageTokens = useMemo(
    () => users.reduce((sum, user) => sum + (usageByUserId.get(user.id)?.tokens ?? 0), 0),
    [usageByUserId, users]
  );

  const updateUser = useCallback((id: string, updater: (user: ApiManagedUser) => ApiManagedUser) => {
    setUsers((prev) => prev.map((user) => (user.id === id ? updater(user) : user)));
  }, []);

  const fetchModelOptions = useCallback(
    async ({ forceRefresh = false }: { forceRefresh?: boolean } = {}) => {
      if (!apiBase) {
        const message = t('notification.connection_required', { defaultValue: '请先连接到服务端' });
        setModelPickerError(message);
        showNotification(message, 'warning');
        return;
      }

      const authKeyCandidate = [
        knownApiKeys[0],
        managedEnabledApiKeys[0],
        ...users.map((user) => user.apiKey).filter(Boolean),
      ]
        .map((item) => String(item ?? '').trim())
        .find(Boolean);

      try {
        setModelPickerError('');
        let list = await fetchModelsFromStore(apiBase, authKeyCandidate, forceRefresh);
        let config = configFromStore;

        if (!config) {
          try {
            config = (await fetchConfig(undefined, false)) as Config;
          } catch {
            config = null;
          }
        }

        const mergedModels = mergeModelOptions(
          list,
          buildModelOptionsFromConfig(config),
          users.flatMap((user) =>
            (normalizeModelNames(user.availableModels) ?? []).map((name) => ({
              name: String(name ?? '').trim(),
            }))
          )
        );

        if (mergedModels.length) {
          useModelsStore.setState((state) => ({
            ...state,
            models: mergedModels,
            error: null,
          }));
          if (!list.length && buildModelOptionsFromConfig(config).length) {
            showNotification(
              t('api_user_management.model_fallback_used', {
                defaultValue: '运行时模型列表为空，已回退到配置中的模型列表。',
              }),
              'info'
            );
          }
          list = mergedModels;
        }

        if (!list.length) {
          const message = t('api_user_management.model_empty', {
            defaultValue: '未获取到可用模型，请先确认服务端存在可用 provider 与模型配置。',
          });
          setModelPickerError(message);
        }
      } catch (error: unknown) {
        const message = getErrorMessage(error);
        const fallback = t('api_user_management.model_load_failed', { defaultValue: '加载模型列表失败' });
        const text = message ? `${fallback}: ${message}` : fallback;
        setModelPickerError(text);
      }
    },
    [
      apiBase,
      configFromStore,
      fetchConfig,
      fetchModelsFromStore,
      knownApiKeys,
      managedEnabledApiKeys,
      showNotification,
      t,
      users,
    ]
  );

  const openModelPicker = (user: ApiManagedUser) => {
    const currentUserModels = normalizeModelNames(user.availableModels) ?? [];
    const modelOptionNames = new Set(modelOptions.map((item) => item.name.toLowerCase()));
    const hasMissingCurrentModels = currentUserModels.some((name) => !modelOptionNames.has(name.toLowerCase()));

    setModelPickerUserId(user.id);
    setModelPickerSearch('');
    setModelPickerSelection(new Set(currentUserModels));
    setModelPickerError('');
    if (!modelOptions.length || !configFromStore || hasMissingCurrentModels) {
      void fetchModelOptions();
    }
  };

  const closeModelPicker = () => {
    setModelPickerUserId(null);
    setModelPickerSearch('');
    setModelPickerSelection(new Set());
    setModelPickerError('');
  };

  const toggleModelSelection = (modelName: string, checked: boolean) => {
    setModelPickerSelection((prev) => {
      const next = new Set(prev);
      if (checked) {
        next.add(modelName);
      } else {
        next.delete(modelName);
      }
      return next;
    });
  };

  const applyModelPickerSelection = () => {
    if (!modelPickerUser) return;
    const selected = Array.from(modelPickerSelection).sort((a, b) => a.localeCompare(b));
    updateUser(modelPickerUser.id, (prev) => ({
      ...prev,
      availableModels: selected.length ? selected : undefined,
    }));
    closeModelPicker();
  };

  const handleGenerateApiKey = (user: ApiManagedUser) => {
    const applyGenerate = () => {
      updateUser(user.id, (prev) => ({
        ...prev,
        apiKey: generateSecureApiKey(),
      }));
    };

    if (!user.apiKey.trim()) {
      applyGenerate();
      return;
    }

    showConfirmation({
      title: t('api_user_management.regenerate_key_title', { defaultValue: '重新生成 API Key' }),
      message: t('api_user_management.regenerate_key_confirm', {
        defaultValue: '将覆盖用户 {{name}} 当前 API Key，是否继续？',
        name: user.name || user.id,
      }),
      variant: 'secondary',
      onConfirm: applyGenerate,
    });
  };

  const handleAddUser = () => {
    setUsers((prev) => [...prev, createEmptyUser(prev.length + 1)]);
  };

  const handleDeleteUser = (target: ApiManagedUser) => {
    showConfirmation({
      title: t('api_user_management.delete_title', { defaultValue: '删除 API 用户' }),
      message: t('api_user_management.delete_confirm', {
        defaultValue: '确定删除用户 "{{name}}" 吗？',
        name: target.name || target.id,
      }),
      variant: 'danger',
      onConfirm: () => {
        setUsers((prev) => prev.filter((user) => user.id !== target.id));
      },
    });
  };

  const toggleUserSelected = (id: string, checked: boolean) => {
    setSelectedUserIds((prev) => {
      if (checked) {
        if (prev.includes(id)) return prev;
        return [...prev, id];
      }
      return prev.filter((item) => item !== id);
    });
  };

  const toggleSelectAllFiltered = (checked: boolean) => {
    setSelectedUserIds((prev) => {
      const set = new Set(prev);
      if (checked) {
        filteredUsers.forEach((user) => set.add(user.id));
      } else {
        filteredUsers.forEach((user) => set.delete(user.id));
      }
      return Array.from(set);
    });
  };

  const validateUsers = (list: ApiManagedUser[]): string | null => {
    const seen = new Set<string>();
    for (let i = 0; i < list.length; i++) {
      const user = list[i];
      const row = i + 1;
      const name = user.name.trim();
      const apiKey = user.apiKey.trim();
      const quotaLimit = Number(user.quotaLimit);
      const limit5h = normalizeNonNegativeInt(user.limit5h);
      const limitWeekly = normalizeNonNegativeInt(user.limitWeekly);
      const limitTotal = normalizeNonNegativeInt(user.limitTotal);
      const validDays = normalizeApiUserValidDays(user.validDays);
      const expiresAt = normalizeIsoDateTime(user.expiresAt);
      if (!name) {
        return t('api_user_management.validation_name', {
          defaultValue: '第 {{row}} 行用户名不能为空',
          row,
        });
      }
      if (!apiKey) {
        return t('api_user_management.validation_api_key', {
          defaultValue: '第 {{row}} 行 API Key 不能为空',
          row,
        });
      }
      if (seen.has(apiKey)) {
        return t('api_user_management.validation_duplicate_key', {
          defaultValue: '存在重复 API Key：{{key}}',
          key: apiKey,
        });
      }
      seen.add(apiKey);
      if (!Number.isFinite(quotaLimit) || quotaLimit < 0) {
        return t('api_user_management.validation_quota', {
          defaultValue: '第 {{row}} 行额度必须为大于等于 0 的数字；0 表示不限制',
          row,
        });
      }
      if (user.limit5h !== undefined && limit5h === undefined) {
        return t('api_user_management.validation_limit_5h', {
          defaultValue: '第 {{row}} 行 5小时限额必须为大于等于 0 的整数；0 表示不限制',
          row,
        });
      }
      if (user.limitWeekly !== undefined && limitWeekly === undefined) {
        return t('api_user_management.validation_limit_weekly', {
          defaultValue: '第 {{row}} 行 每周限额必须为大于等于 0 的整数；0 表示不限制',
          row,
        });
      }
      if (user.limitTotal !== undefined && limitTotal === undefined) {
        return t('api_user_management.validation_limit_total', {
          defaultValue: '第 {{row}} 行 总用量限额必须为大于等于 0 的整数；0 表示不限制',
          row,
        });
      }
      if (user.validDays !== undefined && validDays === undefined) {
        return t('api_user_management.validation_valid_days', {
          defaultValue: '第 {{row}} 行有效期必须为大于等于 0 的数字；0 表示不过期，可支持小数天数',
          row,
        });
      }
      if (user.expiresAt && !expiresAt) {
        return t('api_user_management.validation_expires_at', {
          defaultValue: '第 {{row}} 行过期时间格式无效',
          row,
        });
      }
    }
    return null;
  };

  const handleSave = async () => {
    const validationMessage = validateUsers(users);
    if (validationMessage) {
      showNotification(validationMessage, 'error');
      return;
    }

    setSaving(true);
    try {
      const payload = users.map((user) => {
        const createdAt = normalizeIsoDateTime(user.createdAt) ?? new Date().toISOString();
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
          apiKey: user.apiKey.trim(),
          availableModels: normalizeModelNames(user.availableModels),
          notes: remark,
          quotaLimit: Math.max(0, Math.floor(Number(user.quotaLimit) || 0)),
          limit5h: normalizeNonNegativeInt(user.limit5h),
          limitWeekly: normalizeNonNegativeInt(user.limitWeekly),
          limitTotal: normalizeNonNegativeInt(user.limitTotal),
          validDays,
          expiresAt,
          createdAt,
        };
      });

      const result = await apiUsersApi.save(payload);
      const normalizedUsers = result.users.map(normalizeUserForUi);
      setUsers(normalizedUsers);
      setKnownApiKeys(result.syncedApiKeys);
      setSavedSnapshot(normalizeUsersForComparison(normalizedUsers));
      setSelectedUserIds([]);

      showNotification(
        t('api_user_management.save_success', {
          defaultValue: '保存成功，已同步 {{count}} 个启用且未过期 API Key',
          count: result.syncedApiKeys.length,
        }),
        'success'
      );
      await loadUsageStats({ force: true, staleTimeMs: USAGE_STATS_STALE_TIME_MS });
    } catch (saveError: unknown) {
      const message = getErrorMessage(saveError);
      showNotification(
        `${t('api_user_management.save_failed', { defaultValue: '保存失败' })}${message ? `: ${message}` : ''}`,
        'error'
      );
    } finally {
      setSaving(false);
    }
  };

  const handleImportExistingKeys = async () => {
    setImporting(true);
    try {
      const { syncedApiKeys: keys } = await apiUsersApi.listWithMeta();
      setKnownApiKeys(keys);
      const existingSet = new Set(users.map((user) => user.apiKey.trim()).filter(Boolean));
      const missing = keys.filter((key) => !existingSet.has(key));
      if (!missing.length) {
        showNotification(
          t('api_user_management.import_none', { defaultValue: '没有可导入的新 API Key' }),
          'info'
        );
        return;
      }

      const importedUsers = missing.map((key, index) => {
        const createdAt = new Date().toISOString();
        return {
          ...createEmptyUser(users.length + index + 1),
          name: t('api_user_management.imported_user_name', {
            defaultValue: '用户{{index}}',
            index: users.length + index + 1,
          }),
          apiKey: key,
          createdAt,
          ...createDefaultApiUserLifecycleFields(createdAt),
        };
      });
      setUsers((prev) => [...prev, ...importedUsers]);
      showNotification(
        t('api_user_management.import_success', {
          defaultValue: '已导入 {{count}} 个 API Key，请点击保存生效',
          count: importedUsers.length,
        }),
        'success'
      );
    } catch (importError: unknown) {
      const message = getErrorMessage(importError);
      showNotification(
        `${t('api_user_management.import_failed', { defaultValue: '导入失败' })}${message ? `: ${message}` : ''}`,
        'error'
      );
    } finally {
      setImporting(false);
    }
  };

  const handleDiscardChanges = () => {
    if (!dirty) return;
    showConfirmation({
      title: t('api_user_management.discard_title', { defaultValue: '放弃未保存修改' }),
      message: t('api_user_management.discard_confirm', {
        defaultValue: '将恢复到最近一次加载/保存状态，是否继续？',
      }),
      variant: 'secondary',
      onConfirm: () => {
        void loadPageData();
      },
    });
  };

  const ensureUsersSelected = () => {
    if (selectedUsers.length > 0) return true;
    showNotification(
      t('api_user_management.batch_select_first', { defaultValue: '请先勾选至少一个用户。' }),
      'info'
    );
    return false;
  };

  const handleBatchEnable = () => {
    if (!ensureUsersSelected()) return;
    const targetSet = new Set(selectedUsers.map((user) => user.id));
    setUsers((prev) => prev.map((user) => (targetSet.has(user.id) ? { ...user, enabled: true } : user)));
  };

  const handleBatchDisable = () => {
    if (!ensureUsersSelected()) return;

    const targetSet = new Set(selectedUsers.map((user) => user.id));
    showConfirmation({
      title: t('api_user_management.batch_disable_title', { defaultValue: '批量禁用用户' }),
      message: t('api_user_management.batch_disable_confirm', {
        defaultValue: '将禁用 {{count}} 个已选用户，是否继续？',
        count: selectedUsers.length,
      }),
      variant: 'secondary',
      onConfirm: () => {
        setUsers((prev) => prev.map((user) => (targetSet.has(user.id) ? { ...user, enabled: false } : user)));
      },
    });
  };

  const handleBatchDelete = () => {
    if (!ensureUsersSelected()) return;

    const targetSet = new Set(selectedUsers.map((user) => user.id));
    showConfirmation({
      title: t('api_user_management.batch_delete_title', { defaultValue: '批量删除用户' }),
      message: t('api_user_management.batch_delete_confirm', {
        defaultValue: '将删除 {{count}} 个已选用户，该操作不可恢复，是否继续？',
        count: selectedUsers.length,
      }),
      variant: 'danger',
      onConfirm: () => {
        setUsers((prev) => prev.filter((user) => !targetSet.has(user.id)));
        setSelectedUserIds([]);
      },
    });
  };

  const handleExport = (format: 'csv' | 'json') => {
    const targets = selectedUsers.length > 0 ? selectedUsers : filteredUsers;
    if (!targets.length) {
      showNotification(
        t('api_user_management.export_empty', {
          defaultValue: '没有可导出的用户。请先筛选或勾选记录。',
        }),
        'info'
      );
      return;
    }

    const rows = targets.map((user) => {
      const usage = usageByUserId.get(user.id) ?? createEmptyUsageSnapshot();
      const usage5h = usageByUserId5h.get(user.id) ?? createEmptyUsageSnapshot();
      const usageWeekly = usageByUserIdWeekly.get(user.id) ?? createEmptyUsageSnapshot();
      const usageAll = usageByUserIdAll.get(user.id) ?? createEmptyUsageSnapshot();
      const total = usage.success + usage.failure;
      const used5h = getUsageMetricValue(user, usage5h);
      const usedWeekly = getUsageMetricValue(user, usageWeekly);
      const usedAll = getUsageMetricValue(user, usageAll);

      return {
        id: user.id,
        name: user.name,
        remark: user.remark ?? user.notes ?? '',
        apiKey: user.apiKey,
        availableModels: (user.availableModels ?? []).join('|'),
        enabled: user.enabled,
        lifecycleStatus: getUserLifecycleStatus(user),
        createdAt: user.createdAt ?? '',
        validDays: user.validDays ?? '',
        expiresAt: user.expiresAt ?? '',
        quotaMetric: user.quotaMetric,
        quotaLimit: user.quotaLimit,
        limit5h: user.limit5h ?? '',
        limitWeekly: user.limitWeekly ?? '',
        limitTotal: user.limitTotal ?? '',
        used5h,
        usedWeekly,
        usedTotal: usedAll,
        remaining5h: user.limit5h ? Math.max(user.limit5h - used5h, 0) : '',
        remainingWeekly: user.limitWeekly ? Math.max(user.limitWeekly - usedWeekly, 0) : '',
        remainingTotal: user.limitTotal ? Math.max(user.limitTotal - usedAll, 0) : '',
        requests: usage.requests,
        tokens: usage.tokens,
        failureRate: total > 0 ? Number(((usage.failure / total) * 100).toFixed(2)) : 0,
        lastUsedAt: usage.lastTimestamp ? new Date(usage.lastTimestamp).toISOString() : '',
      };
    });

    if (format === 'json') {
      const blob = new Blob([JSON.stringify(rows, null, 2)], {
        type: 'application/json;charset=utf-8',
      });
      downloadBlob({ filename: createExportFilename('api-users-export', 'json'), blob });
    } else {
      const headers = [
        'id',
        'name',
        'remark',
        'apiKey',
        'availableModels',
        'enabled',
        'lifecycleStatus',
        'createdAt',
        'validDays',
        'expiresAt',
        'quotaMetric',
        'quotaLimit',
        'limit5h',
        'limitWeekly',
        'limitTotal',
        'used5h',
        'usedWeekly',
        'usedTotal',
        'remaining5h',
        'remainingWeekly',
        'remainingTotal',
        'requests',
        'tokens',
        'failureRate',
        'lastUsedAt',
      ];
      const lines = [headers.join(',')];

      rows.forEach((row) => {
        lines.push(
          [
            row.id,
            row.name,
            row.remark,
            row.apiKey,
            row.availableModels,
            row.enabled,
            row.lifecycleStatus,
            row.createdAt,
            row.validDays,
            row.expiresAt,
            row.quotaMetric,
            row.quotaLimit,
            row.limit5h,
            row.limitWeekly,
            row.limitTotal,
            row.used5h,
            row.usedWeekly,
            row.usedTotal,
            row.remaining5h,
            row.remainingWeekly,
            row.remainingTotal,
            row.requests,
            row.tokens,
            row.failureRate,
            row.lastUsedAt,
          ]
            .map((item) => escapeCsvValue(item))
            .join(',')
        );
      });

      const blob = new Blob([`\ufeff${lines.join('\n')}`], {
        type: 'text/csv;charset=utf-8',
      });
      downloadBlob({ filename: createExportFilename('api-users-export', 'csv'), blob });
    }

    showNotification(
      t('api_user_management.export_success', {
        defaultValue:
          selectedUsers.length > 0
            ? '已导出 {{count}} 条已勾选记录。'
            : '已导出 {{count}} 条筛选结果。',
        count: targets.length,
      }),
      'success'
    );
  };

  const renderUsageCell = (user: ApiManagedUser, usage: UserUsageSnapshot) => {
    const used = user.quotaMetric === 'tokens' ? usage.tokens : usage.requests;
    const percent = user.quotaLimit > 0 ? (used / user.quotaLimit) * 100 : 0;
    const safePercent = Number.isFinite(percent) ? percent : 0;
    const progressWidth = Math.max(0, Math.min(safePercent, 100));
    const barClassName =
      safePercent >= 100 ? styles.progressDanger : safePercent >= 80 ? styles.progressWarn : styles.progressSafe;
    return (
      <div className={styles.usageCell}>
        <div className={styles.usageValues}>
          <span className={styles.usageMain}>
            {used.toLocaleString()} / {user.quotaLimit.toLocaleString()}
          </span>
          <span className={styles.usageSub}>{safePercent.toFixed(1)}%</span>
        </div>
        <div
          className={styles.progressTrack}
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(Math.min(safePercent, 100))}
        >
          <div className={`${styles.progressFill} ${barClassName}`} style={{ width: `${progressWidth}%` }} />
        </div>
      </div>
    );
  };

  const renderLifecycleStatus = (user: ApiManagedUser) => {
    const status = getUserLifecycleStatus(user);

    if (status === 'disabled') {
      return (
        <span className={`${styles.statusBadge} ${styles.statusDisabled}`}>
          {t('api_user_management.status_disabled', { defaultValue: '已禁用' })}
        </span>
      );
    }
    if (status === 'expired') {
      return (
        <span className={`${styles.statusBadge} ${styles.statusExpired}`}>
          {t('api_user_management.status_expired', { defaultValue: '已过期' })}
        </span>
      );
    }
    if (status === 'expiring') {
      return (
        <span className={`${styles.statusBadge} ${styles.statusExpiring}`}>
          {t('api_user_management.status_expiring', { defaultValue: '即将过期' })}
        </span>
      );
    }
    return (
      <span className={`${styles.statusBadge} ${styles.statusActive}`}>
        {t('api_user_management.status_active', { defaultValue: '正常' })}
      </span>
    );
  };

  if (loading) {
    return (
      <div className={styles.container}>
        <div className={styles.pageTitle}>{t('api_user_management.title', { defaultValue: 'API 用户管理' })}</div>
        <Card>
          <div className={styles.hint}>{t('common.loading')}</div>
        </Card>
      </div>
    );
  }

  return (
    <div className={styles.container}>
      <div className={styles.pageHeader}>
        <div>
          <h1 className={styles.pageTitle}>{t('api_user_management.title', { defaultValue: 'API 用户管理' })}</h1>
          <p className={styles.description}>
            {t('api_user_management.subtitle', {
              defaultValue:
                '在 api-keys 基础上统一维护客户、备注名、创建时间、有效期、到期时间，并结合 usage 统计观察每个用户消耗。',
            })}
          </p>
        </div>
        <div className={styles.headerActions}>
          <Select
            value={usageRange}
            options={usageRangeOptions}
            onChange={(value) => setUsageRange(value as UsageRange)}
            className={styles.rangeSelect}
            fullWidth={false}
            ariaLabel={t('api_user_management.range_label', { defaultValue: '统计范围' })}
          />
          <Button
            variant="secondary"
            onClick={handleImportExistingKeys}
            loading={importing}
            disabled={!isConnected || saving}
          >
            {t('api_user_management.import_keys', { defaultValue: '导入现有 API Keys' })}
          </Button>
          <Button variant="secondary" onClick={handleAddUser} disabled={!isConnected || saving}>
            {t('api_user_management.add_user', { defaultValue: '新增用户' })}
          </Button>
          <Button variant="secondary" onClick={handleDiscardChanges} disabled={!dirty || saving}>
            {t('api_user_management.discard', { defaultValue: '放弃修改' })}
          </Button>
          <Button onClick={handleSave} loading={saving} disabled={!isConnected}>
            {t('api_user_management.save_and_sync', { defaultValue: '保存并同步' })}
          </Button>
        </div>
      </div>

      {(error || usageError) && <div className={styles.errorBox}>{error || usageError}</div>}

      <div className={styles.statsGrid}>
        <Card className={styles.statCard}>
          <div className={styles.statLabel}>{t('api_user_management.total_users', { defaultValue: '总用户数' })}</div>
          <div className={styles.statValue}>{users.length.toLocaleString()}</div>
        </Card>
        <Card className={styles.statCard}>
          <div className={styles.statLabel}>{t('api_user_management.enabled_users', { defaultValue: '启用用户数' })}</div>
          <div className={styles.statValue}>{users.filter((user) => user.enabled).length.toLocaleString()}</div>
        </Card>
        <Card className={styles.statCard}>
          <div className={styles.statLabel}>{t('api_user_management.expired_users', { defaultValue: '已过期用户' })}</div>
          <div className={styles.statValue}>{expiredUsersCount.toLocaleString()}</div>
        </Card>
        <Card className={styles.statCard}>
          <div className={styles.statLabel}>{t('api_user_management.total_requests', { defaultValue: '请求总量' })}</div>
          <div className={styles.statValue}>{totalUsageRequests.toLocaleString()}</div>
        </Card>
        <Card className={styles.statCard}>
          <div className={styles.statLabel}>{t('api_user_management.total_tokens', { defaultValue: 'Token 总量' })}</div>
          <div className={styles.statValue}>{totalUsageTokens.toLocaleString()}</div>
        </Card>
        <Card className={styles.statCard}>
          <div className={styles.statLabel}>{t('api_user_management.exceeded_users', { defaultValue: '超额度用户' })}</div>
          <div className={styles.statValue}>{exceededUsersCount.toLocaleString()}</div>
        </Card>
      </div>

      {showExpiringReminder && expiringSoonUsers.length > 0 && (
        <Card>
          <div className={styles.reminderBar}>
            <div className={styles.reminderText}>
              {t('api_user_management.expiring_reminder', {
                defaultValue: '有 {{count}} 个用户将在 {{days}} 天内到期。到期后会自动禁用并在下次保存时从 api-keys 同步移除。',
                count: expiringSoonUsers.length,
                days: REMINDER_DAYS,
              })}
            </div>
            <div className={styles.reminderActions}>
              <Button size="sm" variant="secondary" onClick={() => setLifecycleFilter('expiring')}>
                {t('api_user_management.view_expiring', { defaultValue: '查看即将过期' })}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setShowExpiringReminder(false)}>
                {t('common.close', { defaultValue: '关闭' })}
              </Button>
            </div>
          </div>
        </Card>
      )}

      <Card>
        <div className={styles.syncMeta}>
          <span className={styles.metaItem}>
            {t('api_user_management.synced_keys', { defaultValue: '已同步启用且未过期 Key' })}:{' '}
            <strong>{managedEnabledApiKeys.length.toLocaleString()}</strong>
          </span>
          <span className={styles.metaItem}>
            {t('api_user_management.known_keys', { defaultValue: '当前服务端 API Keys' })}:{' '}
            <strong>{knownApiKeys.length.toLocaleString()}</strong>
          </span>
          <span className={styles.metaItem}>
            {t('api_user_management.last_refresh', { defaultValue: '用量更新时间' })}:{' '}
            <strong>{usageLastRefreshedAt ? new Date(usageLastRefreshedAt).toLocaleString() : t('common.not_set')}</strong>
          </span>
          {usageLoading ? <span className={styles.metaLoading}>{t('common.loading')}</span> : null}
        </div>
        {unmanagedApiKeys.length > 0 && (
          <div className={styles.warningBox}>
            {t('api_user_management.unmanaged_warning', {
              defaultValue:
                '检测到 {{count}} 个 API Key 尚未纳入该页面管理。点击“导入现有 API Keys”并保存后，可统一管理。',
              count: unmanagedApiKeys.length,
            })}
          </div>
        )}
      </Card>

      <Card title={t('api_user_management.batch_tools_title', { defaultValue: '批量筛选 / 搜索 / 导出' })}>
        <div className={styles.toolsRow}>
          <input
            className={`input ${styles.searchInput}`}
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            placeholder={t('api_user_management.search_placeholder', {
              defaultValue: '搜索用户名称 / 备注名 / API Key',
            })}
          />
          <Select
            value={lifecycleFilter}
            options={lifecycleFilterOptions}
            onChange={(value) => setLifecycleFilter(value as LifecycleFilter)}
            className={styles.lifecycleSelect}
            fullWidth={false}
            ariaLabel={t('api_user_management.filter_status', { defaultValue: '状态筛选' })}
          />
          <Button
            variant="secondary"
            onClick={() => {
              setSearchQuery('');
              setLifecycleFilter('all');
            }}
            disabled={!hasActiveFilter}
          >
            {t('api_user_management.clear_filter', { defaultValue: '清空筛选' })}
          </Button>
        </div>

        <div className={styles.toolsRowActions}>
          <span className={styles.toolsMeta}>
            {t('api_user_management.filtered_count', {
              defaultValue: '筛选结果 {{filtered}} / 总数 {{total}}，已勾选 {{selected}}',
              filtered: filteredUsers.length,
              total: users.length,
              selected: selectedUsers.length,
            })}
          </span>
          <div className={styles.toolsButtons}>
            <Button size="sm" variant="secondary" onClick={handleBatchEnable} disabled={!selectedUsers.length}>
              {t('api_user_management.batch_enable', { defaultValue: '批量启用' })}
            </Button>
            <Button size="sm" variant="secondary" onClick={handleBatchDisable} disabled={!selectedUsers.length}>
              {t('api_user_management.batch_disable', { defaultValue: '批量禁用' })}
            </Button>
            <Button size="sm" variant="danger" onClick={handleBatchDelete} disabled={!selectedUsers.length}>
              {t('api_user_management.batch_delete', { defaultValue: '批量删除' })}
            </Button>
            <Button size="sm" variant="secondary" onClick={() => handleExport('csv')}>
              {t('api_user_management.export_csv', { defaultValue: '导出 CSV' })}
            </Button>
            <Button size="sm" variant="secondary" onClick={() => handleExport('json')}>
              {t('api_user_management.export_json', { defaultValue: '导出 JSON' })}
            </Button>
          </div>
        </div>
      </Card>

      <Card title={t('api_user_management.table_title', { defaultValue: '用户额度与生命周期管理' })}>
        {users.length === 0 ? (
          <div className={styles.emptyState}>
            {t('api_user_management.empty', {
              defaultValue: '暂无 API 用户，请先导入现有 key 或新增用户。',
            })}
          </div>
        ) : filteredUsers.length === 0 ? (
          <div className={styles.emptyState}>
            {t('api_user_management.empty_filtered', {
              defaultValue: '没有匹配当前筛选条件的用户。',
            })}
          </div>
        ) : (
          <div className={styles.tableWrapper}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th>
                    <input
                      type="checkbox"
                      className={styles.rowCheckbox}
                      checked={allFilteredSelected}
                      onChange={(event) => toggleSelectAllFiltered(event.target.checked)}
                      aria-label={t('api_user_management.select_all_filtered', {
                        defaultValue: '勾选当前筛选结果',
                      })}
                    />
                  </th>
                  <th>{t('api_user_management.col_enabled', { defaultValue: '启用' })}</th>
                  <th>{t('api_user_management.col_name', { defaultValue: '用户名称' })}</th>
                  <th>{t('api_user_management.col_remark', { defaultValue: '备注名' })}</th>
                  <th>{t('api_user_management.col_api_key', { defaultValue: 'API Key' })}</th>
                  <th>{t('api_user_management.col_available_models', { defaultValue: '可使用模型' })}</th>
                  <th>{t('api_user_management.col_created_at', { defaultValue: '建立时间' })}</th>
                  <th>{t('api_user_management.col_valid_days', { defaultValue: '有效期(天)' })}</th>
                  <th>{t('api_user_management.col_expires_at', { defaultValue: '过期时间' })}</th>
                  <th>{t('api_user_management.col_status', { defaultValue: '状态' })}</th>
                  <th>{t('api_user_management.col_metric', { defaultValue: '额度类型' })}</th>
                  <th>{t('api_user_management.col_quota', { defaultValue: '额度' })}</th>
                  <th>{t('api_user_management.col_limit_windows', { defaultValue: '限额(5h/周/总)' })}</th>
                  <th>{t('api_user_management.col_remaining_windows', { defaultValue: '剩余(5h/周/总)' })}</th>
                  <th>{t('api_user_management.col_requests', { defaultValue: '请求数' })}</th>
                  <th>{t('api_user_management.col_tokens', { defaultValue: 'Token 数' })}</th>
                  <th>{t('api_user_management.col_usage', { defaultValue: '额度消耗' })}</th>
                  <th>{t('api_user_management.col_failure', { defaultValue: '失败率' })}</th>
                  <th>{t('api_user_management.col_last_used', { defaultValue: '最近使用' })}</th>
                  <th>{t('common.action')}</th>
                </tr>
              </thead>
              <tbody>
                {filteredUsers.map((user) => {
                  const usage = usageByUserId.get(user.id) ?? createEmptyUsageSnapshot();
                  const usage5h = usageByUserId5h.get(user.id) ?? createEmptyUsageSnapshot();
                  const usageWeekly = usageByUserIdWeekly.get(user.id) ?? createEmptyUsageSnapshot();
                  const usageAll = usageByUserIdAll.get(user.id) ?? createEmptyUsageSnapshot();
                  const used5h = getUsageMetricValue(user, usage5h);
                  const usedWeekly = getUsageMetricValue(user, usageWeekly);
                  const usedTotal = getUsageMetricValue(user, usageAll);
                  const remaining5h = user.limit5h ? Math.max(user.limit5h - used5h, 0) : null;
                  const remainingWeekly = user.limitWeekly ? Math.max(user.limitWeekly - usedWeekly, 0) : null;
                  const remainingTotal = user.limitTotal ? Math.max(user.limitTotal - usedTotal, 0) : null;
                  const total = usage.success + usage.failure;
                  const failureRate = total > 0 ? (usage.failure / total) * 100 : 0;
                  const selected = selectedIdSet.has(user.id);
                  return (
                    <tr key={user.id} className={selected ? styles.rowSelected : undefined}>
                      <td>
                        <input
                          type="checkbox"
                          className={styles.rowCheckbox}
                          checked={selected}
                          onChange={(event) => toggleUserSelected(user.id, event.target.checked)}
                          aria-label={t('api_user_management.select_user', {
                            defaultValue: '勾选用户 {{name}}',
                            name: user.name,
                          })}
                        />
                      </td>
                      <td>
                        <label className={styles.switch}>
                          <input
                            type="checkbox"
                            checked={user.enabled}
                            disabled={!isConnected || saving}
                            onChange={(event) =>
                              updateUser(user.id, (prev) => ({ ...prev, enabled: event.target.checked }))
                            }
                          />
                          <span />
                        </label>
                      </td>
                      <td>
                        <input
                          className={`input ${styles.cellInput}`}
                          value={user.name}
                          disabled={!isConnected || saving}
                          onChange={(event) =>
                            updateUser(user.id, (prev) => ({ ...prev, name: event.target.value }))
                          }
                        />
                      </td>
                      <td>
                        <input
                          className={`input ${styles.cellInput}`}
                          value={user.remark ?? user.notes ?? ''}
                          disabled={!isConnected || saving}
                          onChange={(event) =>
                            updateUser(user.id, (prev) => ({
                              ...prev,
                              remark: event.target.value,
                              notes: event.target.value,
                            }))
                          }
                        />
                      </td>
                      <td>
                        <div className={styles.apiKeyInputGroup}>
                          <input
                            className={`input ${styles.cellInput}`}
                            value={user.apiKey}
                            disabled={!isConnected || saving}
                            onChange={(event) =>
                              updateUser(user.id, (prev) => ({ ...prev, apiKey: event.target.value }))
                            }
                          />
                          <Button
                            variant="secondary"
                            size="sm"
                            disabled={!isConnected || saving}
                            onClick={() => handleGenerateApiKey(user)}
                          >
                            {t('api_user_management.generate_key', { defaultValue: '自动生成' })}
                          </Button>
                        </div>
                      </td>
                      <td>
                        <div className={styles.modelCell}>
                          <div className={styles.modelTags}>
                            {(user.availableModels ?? []).length ? (
                              (user.availableModels ?? []).slice(0, 2).map((model) => (
                                <span key={`${user.id}-${model}`} className={styles.modelTag} title={model}>
                                  {model}
                                </span>
                              ))
                            ) : (
                              <span className={styles.modelTagMuted}>
                                {t('api_user_management.model_unrestricted', { defaultValue: '未限制（全部）' })}
                              </span>
                            )}
                            {(user.availableModels ?? []).length > 2 ? (
                              <span className={styles.modelTagMuted}>+{(user.availableModels ?? []).length - 2}</span>
                            ) : null}
                          </div>
                          <div className={styles.modelActions}>
                            <Button
                              variant="secondary"
                              size="sm"
                              disabled={!isConnected || saving}
                              onClick={() => openModelPicker(user)}
                            >
                              {t('api_user_management.select_models', { defaultValue: '选择模型' })}
                            </Button>
                            <Button
                              variant="secondary"
                              size="sm"
                              disabled={!isConnected || saving || !(user.availableModels ?? []).length}
                              onClick={() =>
                                updateUser(user.id, (prev) => ({
                                  ...prev,
                                  availableModels: undefined,
                                }))
                              }
                            >
                              {t('api_user_management.clear_models', { defaultValue: '清空' })}
                            </Button>
                          </div>
                        </div>
                      </td>
                      <td className={styles.datetime}>{formatDateTime(user.createdAt)}</td>
                      <td>
                        <input
                          className={`input ${styles.numberInput}`}
                          type="number"
                          min={0.1}
                          step={0.1}
                          value={user.validDays ?? ''}
                          placeholder="0"
                          disabled={!isConnected || saving}
                          onChange={(event) => {
                            const nextValidDays = normalizeApiUserValidDays(event.target.value);
                            updateUser(user.id, (prev) => {
                              const createdAt = prev.createdAt ?? new Date().toISOString();
                              return {
                                ...prev,
                                validDays: nextValidDays,
                                expiresAt: deriveApiUserExpiresAt({ createdAt, validDays: nextValidDays }),
                              };
                            });
                          }}
                        />
                      </td>
                      <td>
                        <input
                          className={`input ${styles.datetimeInput}`}
                          type="datetime-local"
                          value={toDateTimeLocalValue(user.expiresAt)}
                          disabled={!isConnected || saving}
                          onChange={(event) => {
                            const nextExpiresAt = parseDateTimeLocalValue(event.target.value);
                            updateUser(user.id, (prev) => {
                              const createdAt = normalizeIsoDateTime(prev.createdAt) ?? new Date().toISOString();
                              const createdAtMs = Date.parse(createdAt);
                              const expiresAtMs = nextExpiresAt ? Date.parse(nextExpiresAt) : NaN;
                              const nextValidDays =
                                Number.isFinite(createdAtMs) && Number.isFinite(expiresAtMs)
                                  ? Math.max(0.001, Math.round(((expiresAtMs - createdAtMs) / DAY_MS) * 1000) / 1000)
                                  : prev.validDays;

                              return {
                                ...prev,
                                validDays: nextValidDays,
                                expiresAt: nextExpiresAt,
                              };
                            });
                          }}
                        />
                      </td>
                      <td>{renderLifecycleStatus(user)}</td>
                      <td>
                        <Select
                          value={user.quotaMetric}
                          options={quotaMetricOptions}
                          fullWidth={false}
                          ariaLabel={t('api_user_management.col_metric', { defaultValue: '额度类型' })}
                          onChange={(value) =>
                            updateUser(user.id, (prev) => ({
                              ...prev,
                              quotaMetric: value as ApiUserQuotaMetric,
                            }))
                          }
                          disabled={!isConnected || saving}
                          className={styles.metricSelect}
                        />
                      </td>
                      <td>
                        <input
                          className={`input ${styles.numberInput}`}
                          type="number"
                          min={0}
                          step={1}
                          value={user.quotaLimit}
                          disabled={!isConnected || saving}
                          onChange={(event) => {
                            const next = Math.max(0, Math.floor(Number(event.target.value) || 0));
                            updateUser(user.id, (prev) => applyApiUserQuotaLimitChange(prev, next));
                          }}
                        />
                        <div className={styles.mutedText}>
                          {t('api_user_management.quota_zero_unlimited', {
                            defaultValue: '0 表示不限制',
                          })}
                        </div>
                      </td>
                      <td>
                        <div className={styles.limitEditor}>
                          <div className={styles.limitLine}>
                            <span className={styles.limitLabel}>5h</span>
                            <input
                              className={`input ${styles.limitInput}`}
                              type="number"
                              min={0}
                              step={1}
                              value={user.limit5h ?? ''}
                              placeholder="0"
                              disabled={!isConnected || saving}
                              onChange={(event) =>
                                updateUser(user.id, (prev) => ({
                                  ...prev,
                                  limit5h: normalizeNonNegativeInt(event.target.value),
                                }))
                              }
                            />
                          </div>
                          <div className={styles.limitLine}>
                            <span className={styles.limitLabel}>7d</span>
                            <input
                              className={`input ${styles.limitInput}`}
                              type="number"
                              min={0}
                              step={1}
                              value={user.limitWeekly ?? ''}
                              placeholder="0"
                              disabled={!isConnected || saving}
                              onChange={(event) =>
                                updateUser(user.id, (prev) => ({
                                  ...prev,
                                  limitWeekly: normalizeNonNegativeInt(event.target.value),
                                }))
                              }
                            />
                          </div>
                          <div className={styles.limitLine}>
                            <span className={styles.limitLabel}>all</span>
                            <input
                              className={`input ${styles.limitInput}`}
                              type="number"
                              min={0}
                              step={1}
                              value={user.limitTotal ?? ''}
                              placeholder="0"
                              disabled={!isConnected || saving}
                              onChange={(event) =>
                                updateUser(user.id, (prev) => ({
                                  ...prev,
                                  limitTotal: normalizeNonNegativeInt(event.target.value),
                                }))
                              }
                            />
                          </div>
                          <div className={styles.mutedText}>
                            {t('api_user_management.limit_zero_unlimited', {
                              defaultValue: '5h / 7d / all 填 0 表示不限制',
                            })}
                          </div>
                        </div>
                      </td>
                      <td className={styles.limitRemainingCell}>
                        <div className={styles.limitLine}>
                          <span className={styles.limitLabel}>5h</span>
                          <strong>{remaining5h !== null ? remaining5h.toLocaleString() : '-'}</strong>
                        </div>
                        <div className={styles.limitLine}>
                          <span className={styles.limitLabel}>7d</span>
                          <strong>{remainingWeekly !== null ? remainingWeekly.toLocaleString() : '-'}</strong>
                        </div>
                        <div className={styles.limitLine}>
                          <span className={styles.limitLabel}>all</span>
                          <strong>{remainingTotal !== null ? remainingTotal.toLocaleString() : '-'}</strong>
                        </div>
                      </td>
                      <td className={styles.numeric}>{usage.requests.toLocaleString()}</td>
                      <td className={styles.numeric}>{usage.tokens.toLocaleString()}</td>
                      <td>{renderUsageCell(user, usage)}</td>
                      <td className={styles.numeric}>{failureRate.toFixed(1)}%</td>
                      <td className={styles.datetime}>
                        {usage.lastTimestamp ? new Date(usage.lastTimestamp).toLocaleString() : '-'}
                      </td>
                      <td>
                        <Button
                          variant="danger"
                          size="sm"
                          disabled={!isConnected || saving}
                          onClick={() => handleDeleteUser(user)}
                        >
                          {t('common.delete')}
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Modal
        open={Boolean(modelPickerUser)}
        onClose={closeModelPicker}
        title={t('api_user_management.model_picker_title', {
          defaultValue: '可使用模型选择：{{name}}',
          name: modelPickerUser?.name ?? '',
        })}
        width={720}
        footer={
          <>
            <Button variant="secondary" onClick={closeModelPicker}>
              {t('common.cancel', { defaultValue: '取消' })}
            </Button>
            <Button variant="secondary" onClick={() => void fetchModelOptions({ forceRefresh: true })} loading={modelsLoading}>
              {t('api_user_management.refresh_models', { defaultValue: '刷新模型列表' })}
            </Button>
            <Button onClick={applyModelPickerSelection} disabled={!modelPickerUser}>
              {t('common.confirm', { defaultValue: '确认' })}
            </Button>
          </>
        }
      >
        <div className={styles.modelPickerBody}>
          <div className={styles.modelPickerMeta}>
            {t('api_user_management.model_picker_hint', {
              defaultValue: '已选 {{selected}} 个模型；空集合表示不限模型。',
              selected: modelPickerSelection.size,
            })}
          </div>
          <input
            className={`input ${styles.modelPickerSearch}`}
            value={modelPickerSearch}
            onChange={(event) => setModelPickerSearch(event.target.value)}
            placeholder={t('api_user_management.model_picker_search', { defaultValue: '搜索模型名称 / 别名' })}
          />

          {modelPickerError ? <div className={styles.errorBox}>{modelPickerError}</div> : null}

          <div className={styles.modelPickerList}>
            {!modelsLoading && filteredModelOptions.length === 0 ? (
              <div className={styles.emptyState}>
                {t('api_user_management.model_picker_empty', {
                  defaultValue: '暂无匹配模型，可刷新后重试。',
                })}
              </div>
            ) : (
              filteredModelOptions.map((model) => {
                const checked = modelPickerSelection.has(model.name);
                return (
                  <label key={model.name} className={styles.modelPickerRow}>
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(event) => toggleModelSelection(model.name, event.target.checked)}
                    />
                    <div className={styles.modelPickerText}>
                      <strong>{model.name}</strong>
                      {model.alias ? <span>{model.alias}</span> : null}
                    </div>
                  </label>
                );
              })
            )}
          </div>
        </div>
      </Modal>
    </div>
  );
}

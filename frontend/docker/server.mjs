import http from 'node:http';
import https from 'node:https';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { parseDocument } from 'yaml';
import { normalizeUsageEventTimestampMs, selectManagementUsagePayload } from './usagePayloadSelection.mjs';

const parseEnvBoolean = (value, fallback = false) => {
  if (value === undefined || value === null || value === '') return fallback;
  const text = String(value).trim().toLowerCase();
  if (!text) return fallback;
  if (['true', '1', 'yes', 'y', 'on'].includes(text)) return true;
  if (['false', '0', 'no', 'n', 'off'].includes(text)) return false;
  return fallback;
};

const rootDir = path.resolve(process.cwd(), 'dist');
const indexPath = path.join(rootDir, 'index.html');
const managementPath = path.join(rootDir, 'management.html');
const serverPath = path.resolve(process.cwd(), 'server.mjs');
const port = Number(process.env.PORT || 80);
const managementApiPrefix = '/v0/management';
const runtimeApiPrefix = '/v1';
const legacyApiPrefix = '/api';
const apiUserConfigPath = String(process.env.API_USER_CONFIG_PATH || '').trim();
const apiUserPolicyCacheMsRaw = Number(process.env.API_USER_POLICY_CACHE_MS || 3000);
const apiUserPolicyCacheMs =
  Number.isFinite(apiUserPolicyCacheMsRaw) && apiUserPolicyCacheMsRaw >= 500 ? apiUserPolicyCacheMsRaw : 3000;
const apiUserManagementKey = String(process.env.API_USER_MANAGEMENT_KEY || '').trim();
const apiUserUsageCacheMsRaw = Number(process.env.API_USER_USAGE_CACHE_MS || 10000);
const apiUserUsageCacheMs =
  Number.isFinite(apiUserUsageCacheMsRaw) && apiUserUsageCacheMsRaw >= 1000 ? apiUserUsageCacheMsRaw : 10000;
const databaseUrl = String(process.env.DATABASE_URL || '').trim();
const apiUserDbEnabled = parseEnvBoolean(process.env.API_USER_DB_ENABLED, Boolean(databaseUrl));
const apiUserDbPolicySync = parseEnvBoolean(process.env.API_USER_DB_POLICY_SYNC, true);
const apiUserDbConnectTimeoutMsRaw = Number(process.env.API_USER_DB_CONNECT_TIMEOUT_MS || 5000);
const apiUserDbConnectTimeoutMs =
  Number.isFinite(apiUserDbConnectTimeoutMsRaw) && apiUserDbConnectTimeoutMsRaw >= 1000
    ? apiUserDbConnectTimeoutMsRaw
    : 5000;
const apiUserUsageSourcesRaw = String(process.env.API_USER_USAGE_SOURCES || '').trim();
const apiUserUsageStorePath = String(
  process.env.API_USER_USAGE_STORE_PATH || path.resolve(process.cwd(), 'api-user-usage.json')
).trim();
const backendRuntimeApiKey = String(process.env.BACKEND_RUNTIME_API_KEY || '').trim();
const API_USER_USAGE_EVENT_TTL_MS = 35 * 24 * 60 * 60 * 1000;
const API_USER_SECTION_KEY = 'api-user-management';
const API_USER_DEFAULT_QUOTA_METRIC = 'tokens';
const API_USER_DEFAULT_QUOTA_LIMIT = 0;
const API_USER_DEFAULT_VALID_DAYS = 0;
const TELEGRAM_SECTION_KEY = 'telegram-bot-management';
const TELEGRAM_DEFAULT_COMMAND_PREFIX = '/api';
const TELEGRAM_DEFAULT_TEMPLATES = {
  addAccount:
    '/api_add <name> <api_key> [remark] [valid_days] [limit_5h] [limit_weekly] [limit_total] [models_csv]',
  queryRemainingTime: '/api_left_time <name_or_api_key>',
  queryRemainingUsage: '/api_left_usage <name_or_api_key>',
};
const TELEGRAM_WEBHOOK_PATH = '/tg/webhook';
const TELEGRAM_RUNTIME_REFRESH_MS = 15000;
const TELEGRAM_POLL_TIMEOUT_SECONDS = 25;
const TELEGRAM_POLL_RETRY_MS = 5000;
const TELEGRAM_API_BASE_URL = 'https://api.telegram.org';

const buildWebRevisionMeta = () => {
  const sourcePaths = [serverPath, managementPath, indexPath].filter((filePath) => fs.existsSync(filePath));
  const hash = crypto.createHash('sha1');
  let latestMtimeMs = 0;

  for (const filePath of sourcePaths) {
    const stat = fs.statSync(filePath);
    if (Number.isFinite(stat.mtimeMs) && stat.mtimeMs > latestMtimeMs) {
      latestMtimeMs = stat.mtimeMs;
    }
    hash.update(path.basename(filePath));
    hash.update('\0');
    hash.update(fs.readFileSync(filePath));
    hash.update('\0');
  }

  return {
    revision: hash.digest('hex').slice(0, 12),
    buildTime: latestMtimeMs ? new Date(latestMtimeMs).toISOString() : new Date().toISOString(),
  };
};

const webRevisionMeta = buildWebRevisionMeta();

const buildWebRevisionHeaders = () => ({
  'X-CPAMC-Web-Revision': webRevisionMeta.revision,
  'X-CPAMC-Web-Build-Time': webRevisionMeta.buildTime,
});

const normalizeBackendBaseUrl = (value) => {
  const raw = String(value || '').trim();
  if (!raw) return '';
  const withoutTrailingSlash = raw.replace(/\/+$/, '');
  return withoutTrailingSlash.replace(/\/v0\/management$/i, '');
};

const backendBaseUrl = normalizeBackendBaseUrl(process.env.BACKEND_BASE_URL);
const backendBase = (() => {
  if (!backendBaseUrl) return null;
  try {
    return new URL(backendBaseUrl);
  } catch {
    return null;
  }
})();

const normalizeUsageSource = (value) => {
  const source = String(value || '').trim().toLowerCase();
  if (source === 'backend') return 'backend';
  if (source === 'db' || source === 'database') return 'db';
  if (source === 'runtime' || source === 'file') return 'runtime';
  return '';
};

const resolveUsageSources = () => {
  const sources = [];
  if (apiUserUsageSourcesRaw) {
    apiUserUsageSourcesRaw
      .split(',')
      .map((item) => normalizeUsageSource(item))
      .filter(Boolean)
      .forEach((item) => {
        if (!sources.includes(item)) sources.push(item);
      });
  }
  if (!sources.length) {
    if (apiUserManagementKey && backendBaseUrl) sources.push('backend');
    if (apiUserDbEnabled && databaseUrl) sources.push('db');
    sources.push('runtime');
  }
  return sources;
};

const apiUserUsageSources = resolveUsageSources();

const apiUserPolicyState = {
  loadedAtMs: 0,
  mtimeMs: 0,
  policiesByApiKey: new Map(),
  lastError: '',
};

const apiUserUsageState = {
  loaded: false,
  lastPersistAtMs: 0,
  eventsByApiKey: new Map(),
  lastError: '',
};

const apiUserBackendUsageState = {
  loadedAtMs: 0,
  snapshotsByApiKey: new Map(),
  payload: null,
  lastError: '',
  inFlight: null,
};

const apiUserDbState = {
  initPromise: null,
  pool: null,
  lastInitAtMs: 0,
  initError: '',
  policySyncError: '',
  usageReadError: '',
  usageWriteError: '',
};

const telegramRuntimeState = {
  configLoadedAtMs: 0,
  configMtimeMs: 0,
  config: null,
  lastConfigError: '',
  mode: 'disabled',
  signature: '',
  nextUpdateOffset: 0,
  pollLoopPromise: null,
  lastRuntimeError: '',
  lastWebhookUrl: '',
  lastWebhookSecret: '',
  lastWebhookCheckedAtMs: 0,
};

if (!fs.existsSync(indexPath)) {
  console.error('dist/index.html not found. Run `npm run build` before docker build.');
  process.exit(1);
}

if (!fs.existsSync(managementPath)) {
  fs.copyFileSync(indexPath, managementPath);
}

const contentTypeByExt = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
};

let responsesWebSocketProxyPromise = null;
const loadResponsesWebSocketProxy = () => {
  if (!responsesWebSocketProxyPromise) {
    responsesWebSocketProxyPromise = import(new URL('./responses-websocket-proxy.mjs', import.meta.url));
  }
  return responsesWebSocketProxyPromise;
};

const getHeaderValue = (value) => {
  if (Array.isArray(value)) return String(value[0] || '').trim();
  return typeof value === 'string' ? value.trim() : '';
};

const stripInlineYamlComment = (value) => {
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    if (ch === '\\' && !escaped) {
      escaped = true;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      escaped = false;
      continue;
    }
    if (ch === '"' && !inSingle && !escaped) {
      inDouble = !inDouble;
      continue;
    }
    if (ch === '#' && !inSingle && !inDouble) {
      return value.slice(0, i).trimEnd();
    }
    escaped = false;
  }
  return value;
};

const parseYamlScalar = (rawValue) => {
  const text = stripInlineYamlComment(String(rawValue || '')).trim();
  if (!text) return '';
  if (text === 'null' || text === '~') return '';
  if (text.startsWith("'") && text.endsWith("'") && text.length >= 2) {
    return text.slice(1, -1).replace(/''/g, "'");
  }
  if (text.startsWith('"') && text.endsWith('"') && text.length >= 2) {
    try {
      return JSON.parse(text);
    } catch {
      return text.slice(1, -1);
    }
  }
  return text;
};

const splitYamlInlineList = (inner) => {
  const parts = [];
  let current = '';
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (ch === '\\' && !escaped) {
      escaped = true;
      current += ch;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === '"' && !inSingle && !escaped) {
      inDouble = !inDouble;
      current += ch;
      continue;
    }
    if (ch === ',' && !inSingle && !inDouble) {
      parts.push(current);
      current = '';
      escaped = false;
      continue;
    }
    current += ch;
    escaped = false;
  }
  if (current.trim()) parts.push(current);
  return parts;
};

const parseYamlInlineList = (rawValue) => {
  const text = stripInlineYamlComment(String(rawValue || '')).trim();
  if (!text) return [];
  if (!text.startsWith('[') || !text.endsWith(']')) {
    const single = parseYamlScalar(text);
    return single ? [single] : [];
  }
  const inner = text.slice(1, -1).trim();
  if (!inner) return [];
  return splitYamlInlineList(inner)
    .map((item) => parseYamlScalar(item))
    .filter(Boolean);
};

const parseYamlBoolean = (value, fallback = true) => {
  if (value === undefined || value === null || value === '') return fallback;
  const text = String(value).trim().toLowerCase();
  if (!text) return fallback;
  if (['true', '1', 'yes', 'y', 'on'].includes(text)) return true;
  if (['false', '0', 'no', 'n', 'off'].includes(text)) return false;
  return fallback;
};

const parseYamlPositiveInteger = (value) => {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.floor(num);
};

const parseYamlDateMs = (value) => {
  const text = String(value || '').trim();
  if (!text) return 0;
  const ms = Date.parse(text);
  return Number.isFinite(ms) ? ms : 0;
};

const normalizeQuotaMetric = (value) => {
  const metric = String(value || '').trim().toLowerCase();
  return metric === 'requests' ? 'requests' : 'tokens';
};

const normalizeStringArray = (value) => {
  const source = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(/[\n,|]+/)
      : null;
  if (!source) return undefined;
  const result = Array.from(new Set(source.map((item) => String(item ?? '').trim()).filter(Boolean)));
  return result.length ? result : undefined;
};

const normalizeIsoDateTime = (value) => {
  const text = String(value ?? '').trim();
  if (!text) return undefined;
  const parsed = Date.parse(text);
  if (!Number.isFinite(parsed)) return undefined;
  return new Date(parsed).toISOString();
};

const normalizePositiveInteger = (value) => {
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) return undefined;
  return Math.round(num * 1000) / 1000;
};

const resolveValidDays = ({ createdAt, validDays, expiresAt }) => {
  const normalizedCreatedAt = normalizeIsoDateTime(createdAt);
  const normalizedExpiresAt = normalizeIsoDateTime(expiresAt);
  if (normalizedCreatedAt && normalizedExpiresAt) {
    const createdMs = Date.parse(normalizedCreatedAt);
    const expiresAtMs = Date.parse(normalizedExpiresAt);
    if (Number.isFinite(createdMs) && Number.isFinite(expiresAtMs) && expiresAtMs > createdMs) {
      return Math.round(((expiresAtMs - createdMs) / (24 * 60 * 60 * 1000)) * 1000) / 1000;
    }
  }
  return normalizePositiveInteger(validDays);
};

const normalizeNonNegativeInteger = (value) => {
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) return undefined;
  return Math.floor(num);
};

const normalizeBoolean = (value, fallback = true) => {
  if (value === undefined || value === null) return fallback;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  const text = String(value).trim().toLowerCase();
  if (['true', '1', 'yes', 'y', 'on'].includes(text)) return true;
  if (['false', '0', 'no', 'n', 'off'].includes(text)) return false;
  return fallback;
};

const deriveExpiresAt = ({ createdAt, validDays, expiresAt }) => {
  if (expiresAt) return expiresAt;
  if (!createdAt || validDays === undefined || validDays <= 0) return undefined;
  const createdMs = Date.parse(createdAt);
  if (!Number.isFinite(createdMs)) return undefined;
  return new Date(createdMs + validDays * 24 * 60 * 60 * 1000).toISOString();
};

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

const createApiUserId = () => `api-user-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;

const normalizeApiManagedUser = (raw, index = 0) => {
  if (!isPlainObject(raw)) return null;

  const name = String(raw.name ?? raw.user ?? raw.username ?? '').trim();
  const apiKey = String(raw['api-key'] ?? raw.apiKey ?? raw.key ?? '').trim();
  if (!name || !apiKey) return null;

  const createdAt = normalizeIsoDateTime(raw['created-at'] ?? raw.createdAt);
  const validDays = resolveValidDays({
    createdAt,
    validDays: raw['valid-days'] ?? raw.validDays,
    expiresAt: raw['expires-at'] ?? raw.expiresAt ?? raw['expired-at'],
  });
  const expiresAt = deriveExpiresAt({
    createdAt,
    validDays,
    expiresAt: normalizeIsoDateTime(raw['expires-at'] ?? raw.expiresAt ?? raw['expired-at']),
  });
  const remark = String(raw.remark ?? raw.notes ?? '').trim() || undefined;

  return {
    id: String(raw.id ?? '').trim() || `api-user-${index + 1}`,
    name,
    apiKey,
    enabled: normalizeBoolean(raw.enabled, true),
    availableModels: normalizeStringArray(
      raw['available-models'] ?? raw.availableModels ?? raw['allowed-models'] ?? raw.allowedModels ?? raw.models
    ),
    quotaMetric: normalizeQuotaMetric(raw['quota-metric'] ?? raw.quotaMetric ?? raw.metric),
    quotaLimit: normalizeNonNegativeInteger(raw['quota-limit'] ?? raw.quotaLimit ?? raw.limit) ?? API_USER_DEFAULT_QUOTA_LIMIT,
    limit5h: normalizeNonNegativeInteger(raw['limit-5h'] ?? raw.limit5h),
    limitWeekly: normalizeNonNegativeInteger(raw['limit-weekly'] ?? raw.limitWeekly ?? raw['limit-week']),
    limitTotal: normalizeNonNegativeInteger(raw['limit-total'] ?? raw.limitTotal),
    validDays,
    expiresAt,
    remark,
    notes: remark,
    createdAt,
    updatedAt: normalizeIsoDateTime(raw['updated-at'] ?? raw.updatedAt),
  };
};

const dedupeAndNormalizeApiUsers = (users) => {
  const seenIds = new Set();
  const seenKeys = new Set();
  const now = new Date().toISOString();
  const deduped = [];

  for (const [index, raw] of users.entries()) {
    const user = normalizeApiManagedUser(raw, index);
    if (!user) continue;
    if (seenKeys.has(user.apiKey)) continue;
    let id = user.id || createApiUserId();
    if (seenIds.has(id)) id = createApiUserId();
    seenIds.add(id);
    seenKeys.add(user.apiKey);
    const createdAt = normalizeIsoDateTime(user.createdAt) ?? now;
    const validDays = resolveValidDays({
      createdAt,
      validDays: user.validDays,
      expiresAt: user.expiresAt,
    });
    const expiresAt = deriveExpiresAt({
      createdAt,
      validDays,
      expiresAt: normalizeIsoDateTime(user.expiresAt),
    });
    deduped.push({
      ...user,
      id,
      createdAt,
      validDays,
      expiresAt,
      updatedAt: now,
    });
  }

  return deduped;
};

const parseApiManagedUsersFromConfig = (yamlText) => {
  const document = parseDocument(yamlText || '{}');
  if (document.errors.length) {
    throw new Error(document.errors[0]?.message ?? 'config.yaml parse failed');
  }
  const root = document.toJS();
  if (!isPlainObject(root)) return [];
  const section = isPlainObject(root[API_USER_SECTION_KEY]) ? root[API_USER_SECTION_KEY] : null;
  const users = Array.isArray(section?.users) ? section.users : [];
  return dedupeAndNormalizeApiUsers(users);
};

const buildApiUserSectionPayload = (users) => {
  const now = new Date().toISOString();
  return {
    version: 2,
    'updated-at': now,
    users: users.map((user) => ({
      id: user.id,
      name: user.name,
      remark: user.remark || undefined,
      'api-key': user.apiKey,
      enabled: Boolean(user.enabled),
      'available-models': normalizeStringArray(user.availableModels),
      'quota-metric': normalizeQuotaMetric(user.quotaMetric),
      'quota-limit': normalizeNonNegativeInteger(user.quotaLimit) ?? API_USER_DEFAULT_QUOTA_LIMIT,
      'limit-5h': normalizeNonNegativeInteger(user.limit5h),
      'limit-weekly': normalizeNonNegativeInteger(user.limitWeekly),
      'limit-total': normalizeNonNegativeInteger(user.limitTotal),
      'valid-days': resolveValidDays({
        createdAt: user.createdAt,
        validDays: user.validDays,
        expiresAt: user.expiresAt,
      }) ?? API_USER_DEFAULT_VALID_DAYS,
      'expires-at': normalizeIsoDateTime(user.expiresAt) || undefined,
      notes: user.remark || user.notes || undefined,
      'created-at': normalizeIsoDateTime(user.createdAt) || now,
      'updated-at': now,
    })),
  };
};

const getEnabledApiKeysFromUsers = (users) => {
  const nowMs = Date.now();
  return Array.from(
    new Set(
      users
        .filter((user) => {
          if (!user.enabled) return false;
          const expiresAt = normalizeIsoDateTime(user.expiresAt);
          if (!expiresAt) return true;
          const expiresAtMs = Date.parse(expiresAt);
          return !Number.isFinite(expiresAtMs) || expiresAtMs > nowMs;
        })
        .map((user) => String(user.apiKey || '').trim())
        .filter(Boolean)
    )
  );
};

const readApiUserConfigYaml = () => {
  if (!apiUserConfigPath) {
    throw new Error('API_USER_CONFIG_PATH is not configured');
  }
  return fs.readFileSync(apiUserConfigPath, 'utf8');
};

const writeApiUserConfigYaml = (yamlText) => {
  if (!apiUserConfigPath) {
    throw new Error('API_USER_CONFIG_PATH is not configured');
  }
  const tempPath = `${apiUserConfigPath}.tmp`;
  fs.writeFileSync(tempPath, yamlText, 'utf8');
  try {
    fs.renameSync(tempPath, apiUserConfigPath);
  } catch (error) {
    // Single-file bind mounts can reject rename-over-write with EBUSY/EXDEV.
    if (!['EBUSY', 'EXDEV', 'EPERM'].includes(error?.code)) {
      try {
        fs.unlinkSync(tempPath);
      } catch {}
      throw error;
    }
    fs.writeFileSync(apiUserConfigPath, yamlText, 'utf8');
    try {
      fs.unlinkSync(tempPath);
    } catch {}
  }
  apiUserPolicyState.loadedAtMs = 0;
  apiUserPolicyState.mtimeMs = 0;
  loadApiUserPolicies();
};

const saveApiManagedUsersToConfig = (inputUsers) => {
  const users = dedupeAndNormalizeApiUsers(Array.isArray(inputUsers) ? inputUsers : []);
  const currentYaml = readApiUserConfigYaml();
  const document = parseDocument(currentYaml || '{}');
  if (document.errors.length) {
    throw new Error(document.errors[0]?.message ?? 'config.yaml parse failed');
  }
  document.set(API_USER_SECTION_KEY, buildApiUserSectionPayload(users));
  document.set('api-keys', getEnabledApiKeysFromUsers(users));
  const nextYaml = document.toString({ indent: 2, lineWidth: 120, minContentWidth: 0 });
  writeApiUserConfigYaml(nextYaml);
  return {
    users,
    syncedApiKeys: getEnabledApiKeysFromUsers(users),
    updatedAt: new Date().toISOString(),
  };
};

const createDefaultTelegramConfig = () => ({
  enabled: false,
  botToken: '',
  webhookUrl: '',
  allowedChatIds: [],
  commandPrefix: TELEGRAM_DEFAULT_COMMAND_PREFIX,
  templates: { ...TELEGRAM_DEFAULT_TEMPLATES },
  updatedAt: undefined,
});

const parseTelegramConfigFromYaml = (yamlText) => {
  const document = parseDocument(yamlText || '{}');
  if (document.errors.length) {
    throw new Error(document.errors[0]?.message ?? 'config.yaml parse failed');
  }
  const root = document.toJS();
  if (!isPlainObject(root)) return createDefaultTelegramConfig();
  const sectionRaw = root[TELEGRAM_SECTION_KEY] ?? root.telegram ?? root['telegram-bot'];
  if (!isPlainObject(sectionRaw)) return createDefaultTelegramConfig();

  const templatesRaw = isPlainObject(sectionRaw.templates) ? sectionRaw.templates : {};
  const commandPrefixRaw = String(sectionRaw['command-prefix'] ?? sectionRaw.commandPrefix ?? TELEGRAM_DEFAULT_COMMAND_PREFIX).trim();
  const commandPrefix = (commandPrefixRaw.startsWith('/') ? commandPrefixRaw : `/${commandPrefixRaw}`).replace(/\s+/g, '');

  return {
    enabled: normalizeBoolean(sectionRaw.enabled, false),
    botToken: String(sectionRaw['bot-token'] ?? sectionRaw.botToken ?? '').trim(),
    webhookUrl: String(sectionRaw['webhook-url'] ?? sectionRaw.webhookUrl ?? '').trim(),
    allowedChatIds: Array.from(
      new Set(
        (Array.isArray(sectionRaw['allowed-chat-ids'] ?? sectionRaw.allowedChatIds)
          ? sectionRaw['allowed-chat-ids'] ?? sectionRaw.allowedChatIds
          : []
        )
          .map((item) => String(item ?? '').trim())
          .filter(Boolean)
      )
    ),
    commandPrefix: commandPrefix || TELEGRAM_DEFAULT_COMMAND_PREFIX,
    templates: {
      addAccount:
        String(templatesRaw['add-account'] ?? templatesRaw.addAccount ?? TELEGRAM_DEFAULT_TEMPLATES.addAccount).trim() ||
        TELEGRAM_DEFAULT_TEMPLATES.addAccount,
      queryRemainingTime:
        String(
          templatesRaw['query-remaining-time'] ??
            templatesRaw.queryRemainingTime ??
            TELEGRAM_DEFAULT_TEMPLATES.queryRemainingTime
        ).trim() || TELEGRAM_DEFAULT_TEMPLATES.queryRemainingTime,
      queryRemainingUsage:
        String(
          templatesRaw['query-remaining-usage'] ??
            templatesRaw.queryRemainingUsage ??
            TELEGRAM_DEFAULT_TEMPLATES.queryRemainingUsage
        ).trim() || TELEGRAM_DEFAULT_TEMPLATES.queryRemainingUsage,
    },
    updatedAt: String(sectionRaw['updated-at'] ?? sectionRaw.updatedAt ?? '').trim() || undefined,
  };
};

const getTelegramRuntimeConfig = (forceRefresh = false) => {
  if (!apiUserConfigPath) {
    telegramRuntimeState.config = createDefaultTelegramConfig();
    return telegramRuntimeState.config;
  }

  const nowMs = Date.now();
  if (!forceRefresh && telegramRuntimeState.config && nowMs - telegramRuntimeState.configLoadedAtMs < 3000) {
    return telegramRuntimeState.config;
  }

  try {
    const stat = fs.statSync(apiUserConfigPath);
    if (!forceRefresh && telegramRuntimeState.config && stat.mtimeMs === telegramRuntimeState.configMtimeMs) {
      telegramRuntimeState.configLoadedAtMs = nowMs;
      return telegramRuntimeState.config;
    }
    const config = parseTelegramConfigFromYaml(fs.readFileSync(apiUserConfigPath, 'utf8'));
    telegramRuntimeState.config = config;
    telegramRuntimeState.configLoadedAtMs = nowMs;
    telegramRuntimeState.configMtimeMs = stat.mtimeMs;
    telegramRuntimeState.lastConfigError = '';
    return config;
  } catch (error) {
    const nextError = error instanceof Error ? error.message : String(error);
    if (nextError !== telegramRuntimeState.lastConfigError) {
      console.warn(`[telegram-runtime] failed to load config: ${nextError}`);
      telegramRuntimeState.lastConfigError = nextError;
    }
    telegramRuntimeState.configLoadedAtMs = nowMs;
    telegramRuntimeState.config = createDefaultTelegramConfig();
    return telegramRuntimeState.config;
  }
};

const tokenizeTelegramCommand = (command) => {
  const regex = /"([^"]*)"|'([^']*)'|(\S+)/g;
  const result = [];
  let match;
  while ((match = regex.exec(String(command || ''))) !== null) {
    const token = String(match[1] ?? match[2] ?? match[3] ?? '').trim();
    if (token) result.push(token);
  }
  return result;
};

const parseTelegramModelsCsv = (raw) => {
  const text = String(raw ?? '').trim();
  if (!text) return undefined;
  return normalizeStringArray(text.split(/[|,]/));
};

const getUsageMetricValue = (user, requests, tokens) =>
  user?.quotaMetric === 'requests' ? Number(requests) || 0 : Number(tokens) || 0;

const findApiUserByTelegramQuery = (users, query) => {
  const rawQuery = String(query || '').trim();
  if (!rawQuery) return null;
  const normalizedQuery = rawQuery.toLowerCase();
  return (
    users.find((item) => {
      const name = String(item.name || '').trim().toLowerCase();
      const remark = String(item.remark ?? item.notes ?? '').trim().toLowerCase();
      const apiKey = String(item.apiKey || '').trim();
      return apiKey === rawQuery || name === normalizedQuery || remark === normalizedQuery;
    }) || null
  );
};

const normalizeTelegramCommandToken = (token) => {
  const raw = String(token || '').trim();
  if (!raw.startsWith('/')) return raw;
  const atIndex = raw.indexOf('@');
  return atIndex > 0 ? raw.slice(0, atIndex) : raw;
};

const formatTelegramUsageWindow = (label, used, limit) => {
  if (!Number.isFinite(Number(limit)) || Number(limit) <= 0) {
    return `${label}：已用 ${Number(used || 0).toLocaleString()} / 未设置限额`;
  }
  const remaining = Math.max(Number(limit) - Number(used || 0), 0);
  return `${label}：已用 ${Number(used || 0).toLocaleString()}，剩余 ${remaining.toLocaleString()}`;
};

const executeTelegramCommand = async (commandText, config) => {
  const tokens = tokenizeTelegramCommand(commandText);
  if (!tokens.length) {
    return '请输入命令，例如：/api_add alice sk-xxxx 客户A 30 0 0 0 gpt-4o,claude-3-7-sonnet';
  }

  const commandPrefixRaw = String(config?.commandPrefix || TELEGRAM_DEFAULT_COMMAND_PREFIX).trim();
  const commandPrefix = (commandPrefixRaw.startsWith('/') ? commandPrefixRaw : `/${commandPrefixRaw}`).replace(/\s+/g, '');
  const [commandToken, ...args] = tokens;
  const command = normalizeTelegramCommandToken(commandToken);
  const cmdAdd = `${commandPrefix}_add`;
  const cmdLeftTime = `${commandPrefix}_left_time`;
  const cmdLeftUsage = `${commandPrefix}_left_usage`;

  if (command === cmdAdd) {
    if (args.length < 2) {
      return `参数不足。用法：${cmdAdd} <name> <api_key> [remark] [valid_days] [limit_5h] [limit_weekly] [limit_total] [models_csv]`;
    }
    const [nameRaw, apiKeyRaw, remark, validDaysRaw, limit5hRaw, limitWeeklyRaw, limitTotalRaw, modelsCsvRaw] = args;
    const name = String(nameRaw || '').trim();
    const apiKey = String(apiKeyRaw || '').trim();
    const availableModels = parseTelegramModelsCsv(modelsCsvRaw);
    if (!name || !apiKey) {
      return '新增失败：name 和 api_key 不能为空。';
    }

    const users = parseApiManagedUsersFromConfig(readApiUserConfigYaml());
    if (users.some((user) => String(user.apiKey || '').trim() === apiKey)) {
      return '新增失败：API Key 已存在。';
    }

    const now = new Date().toISOString();
    const validDays = validDaysRaw === undefined ? API_USER_DEFAULT_VALID_DAYS : Number(validDaysRaw);
    const limit5h = limit5hRaw === undefined ? 0 : Number(limit5hRaw);
    const limitWeekly = limitWeeklyRaw === undefined ? 0 : Number(limitWeeklyRaw);
    const limitTotal = limitTotalRaw === undefined ? 0 : Number(limitTotalRaw);

    const nextUsers = [
      ...users,
      {
        id: `tg-${Date.now()}`,
        name,
        remark: String(remark ?? '').trim() || undefined,
        apiKey,
        availableModels,
        enabled: true,
        quotaMetric: API_USER_DEFAULT_QUOTA_METRIC,
        quotaLimit: API_USER_DEFAULT_QUOTA_LIMIT,
        limit5h: Number.isFinite(limit5h) && limit5h >= 0 ? Math.floor(limit5h) : 0,
        limitWeekly: Number.isFinite(limitWeekly) && limitWeekly >= 0 ? Math.floor(limitWeekly) : 0,
        limitTotal: Number.isFinite(limitTotal) && limitTotal >= 0 ? Math.floor(limitTotal) : 0,
        validDays: Number.isFinite(validDays) && validDays >= 0 ? Math.floor(validDays) : API_USER_DEFAULT_VALID_DAYS,
        expiresAt: deriveExpiresAt({
          createdAt: now,
          validDays: Number.isFinite(validDays) && validDays >= 0 ? Math.floor(validDays) : API_USER_DEFAULT_VALID_DAYS,
        }),
        createdAt: now,
        notes: String(remark ?? '').trim() || undefined,
      },
    ];

    saveApiManagedUsersToConfig(nextUsers);
    telegramRuntimeState.configLoadedAtMs = 0;
    telegramRuntimeState.configMtimeMs = 0;
    return `新增成功：${name}（${apiKey}）已加入 API 用户并同步到 api-keys，模型限制：${availableModels?.join(', ') || '未限制'}。`;
  }

  if (command === cmdLeftTime) {
    if (args.length < 1) {
      return `参数不足。用法：${cmdLeftTime} <name_or_api_key>`;
    }
    const users = parseApiManagedUsersFromConfig(readApiUserConfigYaml());
    const user = findApiUserByTelegramQuery(users, args[0]);
    if (!user) {
      return `未找到用户：${String(args[0] || '').trim()}`;
    }
    if (!user.expiresAt) {
      return `用户 ${user.name} 未设置过期时间。`;
    }
    const expiresAtMs = Date.parse(user.expiresAt);
    if (!Number.isFinite(expiresAtMs)) {
      return `用户 ${user.name} 的过期时间格式无效。`;
    }
    const diff = expiresAtMs - Date.now();
    if (diff <= 0) {
      return `用户 ${user.name} 已过期（${user.expiresAt}）。`;
    }
    const days = Math.floor(diff / (24 * 60 * 60 * 1000));
    const hours = Math.floor((diff % (24 * 60 * 60 * 1000)) / (60 * 60 * 1000));
    return `用户 ${user.name} 剩余时间：${days} 天 ${hours} 小时（到期：${user.expiresAt}）。`;
  }

  if (command === cmdLeftUsage) {
    if (args.length < 1) {
      return `参数不足。用法：${cmdLeftUsage} <name_or_api_key>`;
    }
    const users = parseApiManagedUsersFromConfig(readApiUserConfigYaml());
    const user = findApiUserByTelegramQuery(users, args[0]);
    if (!user) {
      return `未找到用户：${String(args[0] || '').trim()}`;
    }

    const usage = await getUsageSnapshotByApiKey(user.apiKey);
    const used5h = getUsageMetricValue(user, usage.requests5h, usage.tokens5h);
    const usedWeekly = getUsageMetricValue(user, usage.requestsWeekly, usage.tokensWeekly);
    const usedTotal = getUsageMetricValue(user, usage.requestsTotal, usage.tokensTotal);

    return [
      `用户 ${user.name}（按${user.quotaMetric === 'tokens' ? 'Token' : '请求数'}计）`,
      `总计已用：${usedTotal.toLocaleString()}`,
      formatTelegramUsageWindow('5h', used5h, user.limit5h),
      formatTelegramUsageWindow('7d', usedWeekly, user.limitWeekly),
      formatTelegramUsageWindow('总量', usedTotal, user.limitTotal),
    ].join('\n');
  }

  return `未知命令：${command}。支持命令：${cmdAdd} / ${cmdLeftTime} / ${cmdLeftUsage}`;
};

const getTelegramWebhookSecret = (botToken) =>
  crypto.createHash('sha256').update(`${String(botToken || '').trim()}:${apiUserManagementKey || 'cpamc'}`).digest('hex');

const buildTelegramConfigSignature = (config) =>
  [
    config?.enabled ? '1' : '0',
    String(config?.botToken || '').trim(),
    String(config?.webhookUrl || '').trim(),
    String(config?.commandPrefix || TELEGRAM_DEFAULT_COMMAND_PREFIX).trim(),
    Array.isArray(config?.allowedChatIds) ? config.allowedChatIds.join(',') : '',
  ].join('|');

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const telegramApiRequest = async (botToken, method, payload = null, options = {}) => {
  const token = String(botToken || '').trim();
  if (!token) {
    throw new Error('telegram bot token is empty');
  }
  const url = new URL(`${TELEGRAM_API_BASE_URL}/bot${token}/${method}`);
  if (options.query && isPlainObject(options.query)) {
    Object.entries(options.query).forEach(([key, value]) => {
      if (value === undefined || value === null || value === '') return;
      url.searchParams.set(key, String(value));
    });
  }
  const response = await fetch(url, {
    method: payload ? 'POST' : 'GET',
    headers: payload ? { 'Content-Type': 'application/json' } : undefined,
    body: payload ? JSON.stringify(payload) : undefined,
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result?.ok) {
    throw new Error(result?.description || `telegram ${method} failed with status ${response.status}`);
  }
  return result.result;
};

const sendTelegramMessage = async (botToken, chatId, text) => {
  const message = String(text || '').trim();
  if (!message) return;
  await telegramApiRequest(botToken, 'sendMessage', {
    chat_id: chatId,
    text: message,
    disable_web_page_preview: true,
  });
};

const processTelegramUpdate = async (update, config) => {
  const message = isPlainObject(update?.message) ? update.message : isPlainObject(update?.edited_message) ? update.edited_message : null;
  if (!message) return;
  const chatId = String(message?.chat?.id ?? '').trim();
  const text = typeof message?.text === 'string' ? message.text.trim() : '';
  if (!chatId || !text) return;

  const allowedChatIds = Array.isArray(config?.allowedChatIds) ? config.allowedChatIds.map((item) => String(item || '').trim()).filter(Boolean) : [];
  if (allowedChatIds.length && !allowedChatIds.includes(chatId)) {
    return;
  }

  const output = await executeTelegramCommand(text, config);
  if (output) {
    await sendTelegramMessage(config.botToken, chatId, output);
  }
};

const ensureTelegramWebhook = async (config) => {
  const webhookUrl = String(config?.webhookUrl || '').trim();
  const botToken = String(config?.botToken || '').trim();
  if (!webhookUrl || !botToken) return;
  const secret = getTelegramWebhookSecret(botToken);
  const nowMs = Date.now();
  if (
    telegramRuntimeState.lastWebhookUrl === webhookUrl &&
    telegramRuntimeState.lastWebhookSecret === secret &&
    nowMs - telegramRuntimeState.lastWebhookCheckedAtMs < 10 * 60 * 1000
  ) {
    return;
  }
  const info = await telegramApiRequest(botToken, 'getWebhookInfo');
  if (info?.url !== webhookUrl) {
    await telegramApiRequest(botToken, 'setWebhook', {
      url: webhookUrl,
      allowed_updates: ['message'],
      secret_token: secret,
      drop_pending_updates: false,
    });
  }
  telegramRuntimeState.lastWebhookUrl = webhookUrl;
  telegramRuntimeState.lastWebhookSecret = secret;
  telegramRuntimeState.lastWebhookCheckedAtMs = nowMs;
};

const deleteTelegramWebhook = async (botToken) => {
  const token = String(botToken || '').trim();
  if (!token) return;
  try {
    await telegramApiRequest(token, 'deleteWebhook', { drop_pending_updates: false });
  } catch (error) {
    const nextError = error instanceof Error ? error.message : String(error);
    if (nextError !== telegramRuntimeState.lastRuntimeError) {
      console.warn(`[telegram-runtime] deleteWebhook failed: ${nextError}`);
      telegramRuntimeState.lastRuntimeError = nextError;
    }
  }
};

const runTelegramPollLoop = async (signature) => {
  while (telegramRuntimeState.mode === 'polling' && telegramRuntimeState.signature === signature) {
    const config = getTelegramRuntimeConfig();
    if (!config?.enabled || !config?.botToken || String(config?.webhookUrl || '').trim()) {
      break;
    }
    try {
      const query = {
        timeout: TELEGRAM_POLL_TIMEOUT_SECONDS,
        allowed_updates: JSON.stringify(['message']),
      };
      if (telegramRuntimeState.nextUpdateOffset > 0) {
        query.offset = telegramRuntimeState.nextUpdateOffset;
      }
      const updates = await telegramApiRequest(config.botToken, 'getUpdates', null, { query });
      if (Array.isArray(updates)) {
        for (const update of updates) {
          const updateId = Number(update?.update_id);
          if (Number.isFinite(updateId) && updateId >= telegramRuntimeState.nextUpdateOffset) {
            telegramRuntimeState.nextUpdateOffset = updateId + 1;
          }
          await processTelegramUpdate(update, config);
        }
      }
      telegramRuntimeState.lastRuntimeError = '';
    } catch (error) {
      const nextError = error instanceof Error ? error.message : String(error);
      if (nextError !== telegramRuntimeState.lastRuntimeError) {
        console.warn(`[telegram-runtime] polling failed: ${nextError}`);
        telegramRuntimeState.lastRuntimeError = nextError;
      }
      await delay(TELEGRAM_POLL_RETRY_MS);
    }
  }
  telegramRuntimeState.pollLoopPromise = null;
};

const refreshTelegramRuntime = async () => {
  const config = getTelegramRuntimeConfig();
  const signature = buildTelegramConfigSignature(config);
  if (!config?.enabled || !String(config?.botToken || '').trim()) {
    telegramRuntimeState.mode = 'disabled';
    telegramRuntimeState.signature = '';
    telegramRuntimeState.lastWebhookUrl = '';
    telegramRuntimeState.lastWebhookSecret = '';
    telegramRuntimeState.lastWebhookCheckedAtMs = 0;
    return;
  }

  const botToken = String(config.botToken || '').trim();
  const webhookUrl = String(config.webhookUrl || '').trim();

  if (webhookUrl) {
    if (telegramRuntimeState.mode !== 'webhook' || telegramRuntimeState.signature !== signature) {
      telegramRuntimeState.mode = 'webhook';
      telegramRuntimeState.signature = signature;
      telegramRuntimeState.nextUpdateOffset = 0;
    }
    await ensureTelegramWebhook(config);
    return;
  }

  if (telegramRuntimeState.mode !== 'polling' || telegramRuntimeState.signature !== signature) {
    await deleteTelegramWebhook(botToken);
    telegramRuntimeState.mode = 'polling';
    telegramRuntimeState.signature = signature;
    telegramRuntimeState.nextUpdateOffset = 0;
  }

  if (!telegramRuntimeState.pollLoopPromise) {
    telegramRuntimeState.pollLoopPromise = runTelegramPollLoop(signature);
  }
};

const handleTelegramWebhookRequest = async (req, res, pathname) => {
  if (pathname !== TELEGRAM_WEBHOOK_PATH) return false;

  if (String(req.method || 'GET').toUpperCase() !== 'POST') {
    writeJson(res, 405, { error: 'method_not_allowed' });
    return true;
  }

  const config = getTelegramRuntimeConfig();
  if (!config?.enabled || !config?.botToken || !String(config?.webhookUrl || '').trim()) {
    writeJson(res, 404, { error: 'telegram_runtime_disabled' });
    return true;
  }

  const expectedSecret = getTelegramWebhookSecret(config.botToken);
  const receivedSecret = getHeaderValue(req.headers['x-telegram-bot-api-secret-token']);
  if (!receivedSecret || receivedSecret !== expectedSecret) {
    writeJson(res, 401, { error: 'invalid_telegram_secret' });
    return true;
  }

  const body = await readRequestBody(req);
  const payload = parseRequestJson(body, req.headers);
  if (!payload || !isPlainObject(payload)) {
    writeJson(res, 400, { error: 'invalid_json' });
    return true;
  }

  try {
    await processTelegramUpdate(payload, config);
    writeJson(res, 200, { ok: true });
  } catch (error) {
    const nextError = error instanceof Error ? error.message : String(error);
    console.warn(`[telegram-runtime] webhook processing failed: ${nextError}`);
    writeJson(res, 500, { error: 'telegram_processing_failed' });
  }
  return true;
};

const parseApiUserPolicies = (yamlText) => {
  const policies = new Map();
  if (!yamlText || typeof yamlText !== 'string') return policies;

  const lines = yamlText.split(/\r?\n/);
  let inApiUserSection = false;
  let apiUserSectionIndent = -1;
  let inUsersBlock = false;
  let usersIndent = -1;
  let currentUser = null;
  let currentUserIndent = -1;
  let modelsIndent = -1;

  const commitCurrentUser = () => {
    if (!currentUser || !currentUser.apiKey) return;
    const models = Array.from(new Set(currentUser.models.map((item) => item.trim()).filter(Boolean)));
    const policy = {
      apiKey: currentUser.apiKey,
      enabled: parseYamlBoolean(currentUser.enabled, true),
      allowedModels: new Set(models),
      quotaMetric: normalizeQuotaMetric(currentUser.quotaMetric),
      quotaLimit: parseYamlPositiveInteger(currentUser.quotaLimit),
      limit5h: parseYamlPositiveInteger(currentUser.limit5h),
      limitWeekly: parseYamlPositiveInteger(currentUser.limitWeekly),
      limitTotal: parseYamlPositiveInteger(currentUser.limitTotal),
      expiresAtMs: parseYamlDateMs(currentUser.expiresAt),
    };
    policies.set(currentUser.apiKey, policy);
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const indent = line.length - line.trimStart().length;

    if (!inApiUserSection) {
      if (/^api-user-management:\s*$/.test(trimmed)) {
        inApiUserSection = true;
        apiUserSectionIndent = indent;
      }
      continue;
    }

    if (indent <= apiUserSectionIndent && !trimmed.startsWith('-')) {
      if (currentUser) commitCurrentUser();
      break;
    }

    if (!inUsersBlock) {
      if (/^users:\s*$/.test(trimmed)) {
        inUsersBlock = true;
        usersIndent = indent;
      }
      continue;
    }

    if (indent <= usersIndent) {
      if (currentUser) {
        commitCurrentUser();
        currentUser = null;
      }
      inUsersBlock = false;
      currentUserIndent = -1;
      modelsIndent = -1;
      if (indent <= apiUserSectionIndent) break;
      if (/^users:\s*$/.test(trimmed)) {
        inUsersBlock = true;
        usersIndent = indent;
      }
      continue;
    }

    if (trimmed.startsWith('- ')) {
      if (currentUser && modelsIndent >= 0 && indent > modelsIndent) {
        const model = parseYamlScalar(trimmed.slice(2));
        if (model) currentUser.models.push(model);
        continue;
      }

      if (currentUser) commitCurrentUser();
      currentUser = {
        apiKey: '',
        models: [],
        enabled: 'true',
        quotaMetric: 'tokens',
        quotaLimit: '0',
        limit5h: '0',
        limitWeekly: '0',
        limitTotal: '0',
        expiresAt: '',
      };
      currentUserIndent = indent;
      modelsIndent = -1;

      const inline = trimmed.slice(2).trim();
      if (!inline) continue;
      const separatorIndex = inline.indexOf(':');
      if (separatorIndex <= 0) continue;
      const key = inline.slice(0, separatorIndex).trim();
      const rawValue = inline.slice(separatorIndex + 1).trim();
      if (key === 'api-key') {
        currentUser.apiKey = parseYamlScalar(rawValue);
      } else if (key === 'available-models') {
        currentUser.models.push(...parseYamlInlineList(rawValue));
        modelsIndent = indent;
      } else if (key === 'enabled') {
        currentUser.enabled = parseYamlScalar(rawValue);
      } else if (key === 'quota-metric') {
        currentUser.quotaMetric = parseYamlScalar(rawValue);
      } else if (key === 'quota-limit') {
        currentUser.quotaLimit = parseYamlScalar(rawValue);
      } else if (key === 'limit-5h') {
        currentUser.limit5h = parseYamlScalar(rawValue);
      } else if (key === 'limit-weekly' || key === 'limit-week') {
        currentUser.limitWeekly = parseYamlScalar(rawValue);
      } else if (key === 'limit-total') {
        currentUser.limitTotal = parseYamlScalar(rawValue);
      } else if (key === 'expires-at' || key === 'expired-at') {
        currentUser.expiresAt = parseYamlScalar(rawValue);
      }
      continue;
    }

    if (!currentUser || indent <= currentUserIndent) continue;
    if (modelsIndent >= 0 && indent <= modelsIndent) {
      modelsIndent = -1;
    }

    const separatorIndex = trimmed.indexOf(':');
    if (separatorIndex <= 0) continue;
    const key = trimmed.slice(0, separatorIndex).trim();
    const rawValue = trimmed.slice(separatorIndex + 1).trim();

    if (key === 'api-key') {
      currentUser.apiKey = parseYamlScalar(rawValue);
      continue;
    }
    if (key === 'available-models') {
      currentUser.models.push(...parseYamlInlineList(rawValue));
      modelsIndent = indent;
      continue;
    }
    if (key === 'enabled') {
      currentUser.enabled = parseYamlScalar(rawValue);
      continue;
    }
    if (key === 'quota-metric') {
      currentUser.quotaMetric = parseYamlScalar(rawValue);
      continue;
    }
    if (key === 'quota-limit') {
      currentUser.quotaLimit = parseYamlScalar(rawValue);
      continue;
    }
    if (key === 'limit-5h') {
      currentUser.limit5h = parseYamlScalar(rawValue);
      continue;
    }
    if (key === 'limit-weekly' || key === 'limit-week') {
      currentUser.limitWeekly = parseYamlScalar(rawValue);
      continue;
    }
    if (key === 'limit-total') {
      currentUser.limitTotal = parseYamlScalar(rawValue);
      continue;
    }
    if (key === 'expires-at' || key === 'expired-at') {
      currentUser.expiresAt = parseYamlScalar(rawValue);
    }
  }

  if (currentUser) commitCurrentUser();
  return policies;
};

const loadApiUserPolicies = () => {
  if (!apiUserConfigPath) return apiUserPolicyState.policiesByApiKey;

  try {
    const now = Date.now();
    const stat = fs.statSync(apiUserConfigPath);
    const configChanged = stat.mtimeMs !== apiUserPolicyState.mtimeMs;
    if (!configChanged && now - apiUserPolicyState.loadedAtMs < apiUserPolicyCacheMs) {
      return apiUserPolicyState.policiesByApiKey;
    }

    apiUserPolicyState.loadedAtMs = now;
    if (configChanged) {
      const yamlContent = fs.readFileSync(apiUserConfigPath, 'utf8');
      apiUserPolicyState.policiesByApiKey = parseApiUserPolicies(yamlContent);
      apiUserPolicyState.mtimeMs = stat.mtimeMs;
      if (apiUserDbEnabled && databaseUrl && apiUserDbPolicySync) {
        void syncPoliciesToDatabase(apiUserPolicyState.policiesByApiKey, stat.mtimeMs);
      }
    }
    apiUserPolicyState.lastError = '';
  } catch (error) {
    const nextError = error instanceof Error ? error.message : String(error);
    if (nextError !== apiUserPolicyState.lastError) {
      console.warn(`[api-user-policy] failed to load ${apiUserConfigPath}: ${nextError}`);
      apiUserPolicyState.lastError = nextError;
    }
  }

  return apiUserPolicyState.policiesByApiKey;
};

const getApiUserPolicyByApiKey = (apiKey) => {
  const key = String(apiKey || '').trim();
  if (!key) return null;
  const policies = loadApiUserPolicies();
  const policy = policies.get(key);
  return policy || null;
};

const getAllowedModelsForApiKey = (apiKey) => {
  const policy = getApiUserPolicyByApiKey(apiKey);
  if (!policy) return null;
  if (!policy.allowedModels || !policy.allowedModels.size) return null;
  return policy.allowedModels;
};

const extractApiKeyFromHeaders = (headers) => {
  const authorization = getHeaderValue(headers.authorization);
  const bearerMatch = authorization.match(/^Bearer\s+(.+)$/i);
  if (bearerMatch?.[1]) return bearerMatch[1].trim();

  const xApiKey = getHeaderValue(headers['x-api-key']);
  if (xApiKey) return xApiKey;

  const apiKey = getHeaderValue(headers['api-key']);
  if (apiKey) return apiKey;

  return '';
};

const parseRequestJson = (body, headers) => {
  if (!body || !body.length) return null;
  const contentType = getHeaderValue(headers['content-type']).toLowerCase();
  const mayBeJson = !contentType || contentType.includes('application/json') || contentType.includes('+json');
  if (!mayBeJson) return null;
  try {
    return JSON.parse(body.toString('utf8'));
  } catch {
    return null;
  }
};

const resolveRequestedModel = (payload) => {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return '';
  const model = payload.model;
  if (typeof model !== 'string') return '';
  return model.trim();
};

const createEmptyUsageSnapshot = () => ({
  requests5h: 0,
  tokens5h: 0,
  requestsWeekly: 0,
  tokensWeekly: 0,
  requestsTotal: 0,
  tokensTotal: 0,
});

const parseUsageDetailTokens = (detail) => {
  if (!detail || typeof detail !== 'object') return 0;
  const usage = detail.tokens && typeof detail.tokens === 'object' ? detail.tokens : {};
  const total = Number(usage.total_tokens ?? detail.total_tokens);
  if (Number.isFinite(total) && total > 0) return Math.floor(total);
  const input = Number(usage.input_tokens ?? usage.prompt_tokens ?? detail.prompt_tokens);
  const output = Number(usage.output_tokens ?? usage.completion_tokens ?? detail.completion_tokens);
  const reasoning = Number(usage.reasoning_tokens ?? detail.reasoning_tokens);
  const cached = Number(usage.cached_tokens ?? usage.cache_tokens ?? detail.cached_tokens);
  const sum =
    (Number.isFinite(input) && input > 0 ? input : 0) +
    (Number.isFinite(output) && output > 0 ? output : 0) +
    (Number.isFinite(reasoning) && reasoning > 0 ? reasoning : 0) +
    (Number.isFinite(cached) && cached > 0 ? cached : 0);
  return sum > 0 ? Math.floor(sum) : 0;
};

const parseDbPositiveInteger = (value) => {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.floor(num);
};

const API_USER_DB_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS cpam_api_user_policies (
  api_key TEXT PRIMARY KEY,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  available_models JSONB NOT NULL DEFAULT '[]'::jsonb,
  quota_metric TEXT NOT NULL DEFAULT 'tokens',
  quota_limit BIGINT NOT NULL DEFAULT 0,
  limit_5h BIGINT NOT NULL DEFAULT 0,
  limit_weekly BIGINT NOT NULL DEFAULT 0,
  limit_total BIGINT NOT NULL DEFAULT 0,
  expires_at TIMESTAMPTZ NULL,
  source_updated_at TIMESTAMPTZ NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_cpam_api_user_policies_updated_at
  ON cpam_api_user_policies (updated_at DESC);

CREATE TABLE IF NOT EXISTS cpam_api_user_usage_events (
  id BIGSERIAL PRIMARY KEY,
  api_key TEXT NOT NULL,
  event_at TIMESTAMPTZ NOT NULL,
  requests INTEGER NOT NULL DEFAULT 1,
  tokens BIGINT NOT NULL DEFAULT 0,
  failed BOOLEAN NOT NULL DEFAULT FALSE,
  status_code INTEGER NULL,
  model TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_cpam_usage_events_api_key_event_at
  ON cpam_api_user_usage_events (api_key, event_at DESC);

CREATE INDEX IF NOT EXISTS idx_cpam_usage_events_event_at
  ON cpam_api_user_usage_events (event_at DESC);
`;

const ensureDatabaseReady = async () => {
  if (!apiUserDbEnabled || !databaseUrl) return null;
  if (apiUserDbState.pool) return apiUserDbState.pool;

  const nowMs = Date.now();
  if (apiUserDbState.initError && nowMs - apiUserDbState.lastInitAtMs < 10000) {
    return null;
  }

  if (apiUserDbState.initPromise) return apiUserDbState.initPromise;
  apiUserDbState.lastInitAtMs = nowMs;
  apiUserDbState.initPromise = (async () => {
    try {
      const pg = await import('pg');
      const Pool = pg?.Pool;
      if (!Pool) throw new Error('pg Pool is not available');

      const pool = new Pool({
        connectionString: databaseUrl,
        connectionTimeoutMillis: apiUserDbConnectTimeoutMs,
        max: 8,
        idleTimeoutMillis: 10000,
      });
      await pool.query('SELECT 1');
      await pool.query(API_USER_DB_SCHEMA_SQL);
      apiUserDbState.pool = pool;
      apiUserDbState.initError = '';
      return pool;
    } catch (error) {
      const nextError = error instanceof Error ? error.message : String(error);
      if (nextError !== apiUserDbState.initError) {
        console.warn(`[api-user-db] init failed: ${nextError}`);
        apiUserDbState.initError = nextError;
      }
      return null;
    } finally {
      apiUserDbState.initPromise = null;
    }
  })();

  return apiUserDbState.initPromise;
};

const syncPoliciesToDatabase = async (policies, sourceMtimeMs = 0) => {
  if (!apiUserDbEnabled || !apiUserDbPolicySync || !policies || !policies.size) return;
  const pool = await ensureDatabaseReady();
  if (!pool) return;

  const rows = Array.from(policies.values()).map((policy) => ({
    apiKey: policy.apiKey,
    enabled: Boolean(policy.enabled),
    models: Array.from(policy.allowedModels || []),
    quotaMetric: policy.quotaMetric === 'requests' ? 'requests' : 'tokens',
    quotaLimit: parseDbPositiveInteger(policy.quotaLimit),
    limit5h: parseDbPositiveInteger(policy.limit5h),
    limitWeekly: parseDbPositiveInteger(policy.limitWeekly),
    limitTotal: parseDbPositiveInteger(policy.limitTotal),
    expiresAt: policy.expiresAtMs > 0 ? new Date(policy.expiresAtMs).toISOString() : null,
    sourceUpdatedAt: sourceMtimeMs > 0 ? new Date(sourceMtimeMs).toISOString() : null,
  }));

  try {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      for (const row of rows) {
        await client.query(
          `
            INSERT INTO cpam_api_user_policies (
              api_key,
              enabled,
              available_models,
              quota_metric,
              quota_limit,
              limit_5h,
              limit_weekly,
              limit_total,
              expires_at,
              source_updated_at,
              updated_at
            ) VALUES ($1, $2, $3::jsonb, $4, $5, $6, $7, $8, $9, $10, NOW())
            ON CONFLICT (api_key) DO UPDATE SET
              enabled = EXCLUDED.enabled,
              available_models = EXCLUDED.available_models,
              quota_metric = EXCLUDED.quota_metric,
              quota_limit = EXCLUDED.quota_limit,
              limit_5h = EXCLUDED.limit_5h,
              limit_weekly = EXCLUDED.limit_weekly,
              limit_total = EXCLUDED.limit_total,
              expires_at = EXCLUDED.expires_at,
              source_updated_at = EXCLUDED.source_updated_at,
              updated_at = NOW()
          `,
          [
            row.apiKey,
            row.enabled,
            JSON.stringify(row.models),
            row.quotaMetric,
            row.quotaLimit,
            row.limit5h,
            row.limitWeekly,
            row.limitTotal,
            row.expiresAt,
            row.sourceUpdatedAt,
          ]
        );
      }
      await client.query('COMMIT');
      apiUserDbState.policySyncError = '';
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  } catch (error) {
    const nextError = error instanceof Error ? error.message : String(error);
    if (nextError !== apiUserDbState.policySyncError) {
      console.warn(`[api-user-db] policy sync failed: ${nextError}`);
      apiUserDbState.policySyncError = nextError;
    }
  }
};

const loadUsageSnapshotFromDatabase = async (apiKey, nowMs = Date.now()) => {
  if (!apiUserDbEnabled || !databaseUrl) return null;
  const pool = await ensureDatabaseReady();
  if (!pool) return null;

  try {
    const result = await pool.query(
      `
        SELECT
          COUNT(*)::BIGINT AS event_count,
          COALESCE(SUM(requests), 0)::BIGINT AS requests_total,
          COALESCE(SUM(tokens), 0)::BIGINT AS tokens_total,
          COALESCE(SUM(requests) FILTER (WHERE event_at >= $2), 0)::BIGINT AS requests_5h,
          COALESCE(SUM(tokens) FILTER (WHERE event_at >= $2), 0)::BIGINT AS tokens_5h,
          COALESCE(SUM(requests) FILTER (WHERE event_at >= $3), 0)::BIGINT AS requests_weekly,
          COALESCE(SUM(tokens) FILTER (WHERE event_at >= $3), 0)::BIGINT AS tokens_weekly
        FROM cpam_api_user_usage_events
        WHERE api_key = $1
      `,
      [apiKey, new Date(nowMs - 5 * 60 * 60 * 1000).toISOString(), new Date(nowMs - 7 * 24 * 60 * 60 * 1000).toISOString()]
    );
    if (!result.rows?.length) return null;
    const row = result.rows[0];
    if (parseDbPositiveInteger(row.event_count) <= 0) return null;
    apiUserDbState.usageReadError = '';
    return {
      requests5h: parseDbPositiveInteger(row.requests_5h),
      tokens5h: parseDbPositiveInteger(row.tokens_5h),
      requestsWeekly: parseDbPositiveInteger(row.requests_weekly),
      tokensWeekly: parseDbPositiveInteger(row.tokens_weekly),
      requestsTotal: parseDbPositiveInteger(row.requests_total),
      tokensTotal: parseDbPositiveInteger(row.tokens_total),
    };
  } catch (error) {
    const nextError = error instanceof Error ? error.message : String(error);
    if (nextError !== apiUserDbState.usageReadError) {
      console.warn(`[api-user-db] usage read failed: ${nextError}`);
      apiUserDbState.usageReadError = nextError;
    }
    return null;
  }
};

const persistUsageEventToDatabase = async (apiKey, event) => {
  if (!apiUserDbEnabled || !databaseUrl) return;
  const pool = await ensureDatabaseReady();
  if (!pool) return;
  try {
    await pool.query(
      `
        INSERT INTO cpam_api_user_usage_events (
          api_key, event_at, requests, tokens, failed, status_code, model
        ) VALUES ($1, $2, $3, $4, $5, $6, $7)
      `,
      [
        apiKey,
        new Date(Number(event.timestampMs) || Date.now()).toISOString(),
        Number(event.requests) > 0 ? Math.floor(Number(event.requests)) : 1,
        Number(event.tokens) > 0 ? Math.floor(Number(event.tokens)) : 0,
        Boolean(event.failed),
        Number.isFinite(Number(event.statusCode)) ? Math.floor(Number(event.statusCode)) : null,
        typeof event.model === 'string' ? event.model.trim() || null : null,
      ]
    );
    apiUserDbState.usageWriteError = '';
  } catch (error) {
    const nextError = error instanceof Error ? error.message : String(error);
    if (nextError !== apiUserDbState.usageWriteError) {
      console.warn(`[api-user-db] usage write failed: ${nextError}`);
      apiUserDbState.usageWriteError = nextError;
    }
  }
};

const buildUsageSnapshotsFromManagementPayload = (payload, nowMs = Date.now()) => {
  const snapshots = new Map();
  const usage = payload && typeof payload === 'object' ? payload.usage : null;
  const apis = usage && typeof usage === 'object' ? usage.apis : null;
  if (!apis || typeof apis !== 'object') return snapshots;

  const min5h = nowMs - 5 * 60 * 60 * 1000;
  const minWeekly = nowMs - 7 * 24 * 60 * 60 * 1000;

  Object.entries(apis).forEach(([apiKey, apiUsage]) => {
    if (!apiKey || !apiUsage || typeof apiUsage !== 'object') return;
    const snapshot = createEmptyUsageSnapshot();

    const totalRequests = Number(apiUsage.total_requests);
    const totalTokens = Number(apiUsage.total_tokens);
    if (Number.isFinite(totalRequests) && totalRequests > 0) snapshot.requestsTotal = Math.floor(totalRequests);
    if (Number.isFinite(totalTokens) && totalTokens > 0) snapshot.tokensTotal = Math.floor(totalTokens);

    let requestsFromDetails = 0;
    let tokensFromDetails = 0;
    const models = apiUsage.models && typeof apiUsage.models === 'object' ? Object.values(apiUsage.models) : [];
    models.forEach((modelUsage) => {
      if (!modelUsage || typeof modelUsage !== 'object' || !Array.isArray(modelUsage.details)) return;
      modelUsage.details.forEach((detail) => {
        const timestampMs = Date.parse(String(detail?.timestamp || ''));
        if (!Number.isFinite(timestampMs) || timestampMs <= 0 || timestampMs > nowMs) return;
        const tokens = parseUsageDetailTokens(detail);
        requestsFromDetails += 1;
        tokensFromDetails += tokens;
        if (timestampMs >= minWeekly) {
          snapshot.requestsWeekly += 1;
          snapshot.tokensWeekly += tokens;
        }
        if (timestampMs >= min5h) {
          snapshot.requests5h += 1;
          snapshot.tokens5h += tokens;
        }
      });
    });

    if (snapshot.requestsTotal <= 0) snapshot.requestsTotal = requestsFromDetails;
    if (snapshot.tokensTotal <= 0) snapshot.tokensTotal = tokensFromDetails;
    snapshots.set(apiKey, snapshot);
  });

  return snapshots;
};

const loadBackendUsageSnapshots = async (nowMs = Date.now()) => {
  if (!apiUserManagementKey || !backendBaseUrl) {
    return apiUserBackendUsageState.snapshotsByApiKey;
  }

  if (apiUserBackendUsageState.snapshotsByApiKey.size > 0 && nowMs - apiUserBackendUsageState.loadedAtMs < apiUserUsageCacheMs) {
    return apiUserBackendUsageState.snapshotsByApiKey;
  }

  const payload = await loadBackendUsagePayload();
  if (!payload) {
    return apiUserBackendUsageState.snapshotsByApiKey;
  }

  apiUserBackendUsageState.snapshotsByApiKey = buildUsageSnapshotsFromManagementPayload(payload, nowMs);
  return apiUserBackendUsageState.snapshotsByApiKey;
};

const loadUsageEventsFromDisk = () => {
  if (apiUserUsageState.loaded) return;
  apiUserUsageState.loaded = true;
  if (!apiUserUsageStorePath) return;

  try {
    if (!fs.existsSync(apiUserUsageStorePath)) return;
    const raw = fs.readFileSync(apiUserUsageStorePath, 'utf8');
    const payload = JSON.parse(raw);
    const eventsRecord = payload && typeof payload === 'object' ? payload.events : null;
    if (!eventsRecord || typeof eventsRecord !== 'object') return;

    Object.entries(eventsRecord).forEach(([apiKey, events]) => {
      if (!Array.isArray(events)) return;
      const normalized = events
        .map((item) => {
          if (!item || typeof item !== 'object') return null;
          const timestampMs = Number(item.ts ?? item.timestampMs ?? 0);
          const requests = Number(item.req ?? item.requests ?? 0);
          const tokens = Number(item.tok ?? item.tokens ?? 0);
          const failed = Boolean(item.fail ?? item.failed ?? false);
          if (!Number.isFinite(timestampMs) || timestampMs <= 0) return null;
          return {
            timestampMs,
            requests: Number.isFinite(requests) && requests > 0 ? Math.floor(requests) : 1,
            tokens: Number.isFinite(tokens) && tokens > 0 ? Math.floor(tokens) : 0,
            failed,
            model: typeof item.model === 'string' ? item.model.trim() : '',
            statusCode:
              Number.isFinite(Number(item.statusCode)) && Number(item.statusCode) > 0
                ? Math.floor(Number(item.statusCode))
                : undefined,
          };
        })
        .filter(Boolean);
      if (normalized.length) {
        apiUserUsageState.eventsByApiKey.set(apiKey, normalized);
      }
    });
    apiUserUsageState.lastError = '';
  } catch (error) {
    const nextError = error instanceof Error ? error.message : String(error);
    if (nextError !== apiUserUsageState.lastError) {
      console.warn(`[api-user-usage] failed to load ${apiUserUsageStorePath}: ${nextError}`);
      apiUserUsageState.lastError = nextError;
    }
  }
};

const pruneUsageEvents = (nowMs = Date.now()) => {
  loadUsageEventsFromDisk();
  const minTimestamp = nowMs - API_USER_USAGE_EVENT_TTL_MS;
  for (const [apiKey, events] of apiUserUsageState.eventsByApiKey.entries()) {
    const filtered = events.filter((item) => item.timestampMs >= minTimestamp);
    if (filtered.length) {
      apiUserUsageState.eventsByApiKey.set(apiKey, filtered);
    } else {
      apiUserUsageState.eventsByApiKey.delete(apiKey);
    }
  }
};

const persistUsageEventsToDisk = (nowMs = Date.now()) => {
  if (!apiUserUsageStorePath) return;
  if (nowMs - apiUserUsageState.lastPersistAtMs < 3000) return;
  apiUserUsageState.lastPersistAtMs = nowMs;

  try {
    const events = {};
    for (const [apiKey, rows] of apiUserUsageState.eventsByApiKey.entries()) {
      if (!rows.length) continue;
      events[apiKey] = rows.map((item) => ({
        ts: item.timestampMs,
        req: item.requests,
        tok: item.tokens,
        fail: item.failed,
        model: typeof item.model === 'string' ? item.model : undefined,
        statusCode: Number.isFinite(Number(item.statusCode)) ? Number(item.statusCode) : undefined,
      }));
    }

    const payload = {
      version: 1,
      updated_at: new Date(nowMs).toISOString(),
      events,
    };

    const tmpPath = `${apiUserUsageStorePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(payload), 'utf8');
    fs.renameSync(tmpPath, apiUserUsageStorePath);
    apiUserUsageState.lastError = '';
  } catch (error) {
    const nextError = error instanceof Error ? error.message : String(error);
    if (nextError !== apiUserUsageState.lastError) {
      console.warn(`[api-user-usage] failed to persist ${apiUserUsageStorePath}: ${nextError}`);
      apiUserUsageState.lastError = nextError;
    }
  }
};

const recordUsageEvent = (apiKey, event) => {
  const key = String(apiKey || '').trim();
  if (!key) return;

  loadUsageEventsFromDisk();
  pruneUsageEvents(event.timestampMs || Date.now());

  const rows = apiUserUsageState.eventsByApiKey.get(key) || [];
  rows.push({
    timestampMs: Number(event.timestampMs) || Date.now(),
    requests: Number(event.requests) > 0 ? Math.floor(Number(event.requests)) : 1,
    tokens: Number(event.tokens) > 0 ? Math.floor(Number(event.tokens)) : 0,
    failed: Boolean(event.failed),
    model: typeof event.model === 'string' ? event.model.trim() || '' : '',
    statusCode: Number.isFinite(Number(event.statusCode)) ? Math.floor(Number(event.statusCode)) : undefined,
  });
  apiUserUsageState.eventsByApiKey.set(key, rows);
  persistUsageEventsToDisk();
  if (apiUserDbEnabled && databaseUrl) {
    void persistUsageEventToDatabase(key, event);
  }
};

const getRuntimeUsageSnapshotByApiKey = (apiKey, nowMs = Date.now()) => {
  loadUsageEventsFromDisk();
  pruneUsageEvents(nowMs);
  const rows = apiUserUsageState.eventsByApiKey.get(apiKey) || [];
  if (!rows.length) return null;

  const snapshot = {
    requests5h: 0,
    tokens5h: 0,
    requestsWeekly: 0,
    tokensWeekly: 0,
    requestsTotal: 0,
    tokensTotal: 0,
  };

  const min5h = nowMs - 5 * 60 * 60 * 1000;
  const minWeekly = nowMs - 7 * 24 * 60 * 60 * 1000;

  rows.forEach((row) => {
    const ts = Number(row.timestampMs);
    if (!Number.isFinite(ts) || ts <= 0) return;
    const req = Number(row.requests) > 0 ? Number(row.requests) : 1;
    const tok = Number(row.tokens) > 0 ? Number(row.tokens) : 0;
    snapshot.requestsTotal += req;
    snapshot.tokensTotal += tok;
    if (ts >= minWeekly && ts <= nowMs) {
      snapshot.requestsWeekly += req;
      snapshot.tokensWeekly += tok;
    }
    if (ts >= min5h && ts <= nowMs) {
      snapshot.requests5h += req;
      snapshot.tokens5h += tok;
    }
  });

  return snapshot;
};

const createEmptyUsageResponse = () => ({
  total_requests: 0,
  success_count: 0,
  failure_count: 0,
  total_tokens: 0,
  apis: {},
});

const createUsageDetailFromEvent = (apiKey, event) => {
  const timestampMs = Number(event?.timestampMs);
  const timestamp =
    Number.isFinite(timestampMs) && timestampMs > 0 ? new Date(timestampMs).toISOString() : new Date().toISOString();
  const totalTokens = Number(event?.tokens);
  return {
    timestamp,
    source: apiKey,
    auth_index: 0,
    failed: Boolean(event?.failed),
    status_code: Number.isFinite(Number(event?.statusCode)) ? Math.floor(Number(event.statusCode)) : undefined,
    tokens: {
      input_tokens: 0,
      output_tokens: 0,
      reasoning_tokens: 0,
      cached_tokens: 0,
      total_tokens: Number.isFinite(totalTokens) && totalTokens > 0 ? Math.floor(totalTokens) : 0,
    },
  };
};

const recomputeUsageSummary = (usagePayload) => {
  const payload = usagePayload && typeof usagePayload === 'object' ? usagePayload : createEmptyUsageResponse();
  const apis = payload.apis && typeof payload.apis === 'object' ? payload.apis : {};
  const nextApis = {};
  let totalRequests = 0;
  let successCount = 0;
  let failureCount = 0;
  let totalTokens = 0;

  Object.entries(apis).forEach(([apiKey, apiEntry]) => {
    if (!apiEntry || typeof apiEntry !== 'object') return;
    const models = apiEntry.models && typeof apiEntry.models === 'object' ? apiEntry.models : {};
    const nextModels = {};
    let apiTotalRequests = 0;
    let apiSuccessCount = 0;
    let apiFailureCount = 0;
    let apiTotalTokens = 0;

    Object.entries(models).forEach(([modelName, modelEntry]) => {
      if (!modelEntry || typeof modelEntry !== 'object') return;
      const details = Array.isArray(modelEntry.details) ? modelEntry.details : [];
      const normalizedDetails = details
        .filter((detail) => detail && typeof detail === 'object' && typeof detail.timestamp === 'string')
        .map((detail) => {
          const tokens = detail.tokens && typeof detail.tokens === 'object' ? detail.tokens : {};
          const total = Number(tokens.total_tokens);
          return {
            ...detail,
            tokens: {
              input_tokens: Number(tokens.input_tokens) > 0 ? Math.floor(Number(tokens.input_tokens)) : 0,
              output_tokens: Number(tokens.output_tokens) > 0 ? Math.floor(Number(tokens.output_tokens)) : 0,
              reasoning_tokens: Number(tokens.reasoning_tokens) > 0 ? Math.floor(Number(tokens.reasoning_tokens)) : 0,
              cached_tokens:
                Number(tokens.cached_tokens ?? tokens.cache_tokens) > 0
                  ? Math.floor(Number(tokens.cached_tokens ?? tokens.cache_tokens))
                  : 0,
              total_tokens: Number.isFinite(total) && total > 0 ? Math.floor(total) : 0,
            },
          };
        })
        .sort((a, b) => Date.parse(String(b.timestamp || '')) - Date.parse(String(a.timestamp || '')));

      if (!normalizedDetails.length) return;

      const modelFailureCount = normalizedDetails.filter((detail) => detail.failed === true).length;
      const modelSuccessCount = normalizedDetails.length - modelFailureCount;
      const modelTotalTokens = normalizedDetails.reduce(
        (sum, detail) => sum + (Number(detail.tokens?.total_tokens) > 0 ? Number(detail.tokens.total_tokens) : 0),
        0
      );

      nextModels[modelName] = {
        ...modelEntry,
        total_requests: normalizedDetails.length,
        success_count: modelSuccessCount,
        failure_count: modelFailureCount,
        total_tokens: modelTotalTokens,
        details: normalizedDetails,
      };

      apiTotalRequests += normalizedDetails.length;
      apiSuccessCount += modelSuccessCount;
      apiFailureCount += modelFailureCount;
      apiTotalTokens += modelTotalTokens;
    });

    if (!Object.keys(nextModels).length) return;

    nextApis[apiKey] = {
      ...apiEntry,
      total_requests: apiTotalRequests,
      success_count: apiSuccessCount,
      failure_count: apiFailureCount,
      total_tokens: apiTotalTokens,
      models: nextModels,
    };

    totalRequests += apiTotalRequests;
    successCount += apiSuccessCount;
    failureCount += apiFailureCount;
    totalTokens += apiTotalTokens;
  });

  return {
    ...payload,
    total_requests: totalRequests,
    success_count: successCount,
    failure_count: failureCount,
    total_tokens: totalTokens,
    apis: nextApis,
  };
};

const buildUsagePayloadFromEventRows = (rows) => {
  const payload = createEmptyUsageResponse();
  const apis = payload.apis;

  rows.forEach((row) => {
    const apiKey = String(row?.apiKey || '').trim();
    if (!apiKey) return;
    const model = typeof row?.model === 'string' && row.model.trim() ? row.model.trim() : 'unknown';
    const apiEntry = apis[apiKey] || { models: {} };
    const modelEntry = apiEntry.models[model] || { details: [] };
    modelEntry.details.push(createUsageDetailFromEvent(apiKey, row));
    apiEntry.models[model] = modelEntry;
    apis[apiKey] = apiEntry;
  });

  return recomputeUsageSummary(payload);
};

const createUsageEventSignature = (apiKey, event) => {
  const model = typeof event?.model === 'string' ? event.model.trim() : '';
  const statusCode = Number.isFinite(Number(event?.statusCode)) ? Math.floor(Number(event.statusCode)) : 0;
  return [
    apiKey,
    Number(event?.timestampMs) || 0,
    Number(event?.requests) || 1,
    Number(event?.tokens) || 0,
    Boolean(event?.failed) ? '1' : '0',
    model,
    statusCode,
  ].join('|');
};

const getRuntimeUsageEventRows = (nowMs = Date.now()) => {
  loadUsageEventsFromDisk();
  pruneUsageEvents(nowMs);
  const rows = [];
  for (const [apiKey, events] of apiUserUsageState.eventsByApiKey.entries()) {
    events.forEach((event) => {
      rows.push({
        apiKey,
        timestampMs: Number(event.timestampMs) || nowMs,
        requests: Number(event.requests) > 0 ? Math.floor(Number(event.requests)) : 1,
        tokens: Number(event.tokens) > 0 ? Math.floor(Number(event.tokens)) : 0,
        failed: Boolean(event.failed),
        model: typeof event.model === 'string' ? event.model.trim() : '',
        statusCode: Number.isFinite(Number(event.statusCode)) ? Math.floor(Number(event.statusCode)) : undefined,
      });
    });
  }
  return rows.sort((a, b) => Number(b.timestampMs) - Number(a.timestampMs));
};

const buildRuntimeUsageExportEvents = () => {
  const rows = getRuntimeUsageEventRows();
  const events = {};
  rows.forEach((row) => {
    if (!events[row.apiKey]) events[row.apiKey] = [];
    events[row.apiKey].push({
      ts: row.timestampMs,
      req: row.requests,
      tok: row.tokens,
      fail: row.failed,
      model: row.model || undefined,
      statusCode: Number.isFinite(Number(row.statusCode)) ? Number(row.statusCode) : undefined,
    });
  });
  return events;
};

const loadUsageEventRowsFromDatabase = async () => {
  if (!apiUserDbEnabled || !databaseUrl) return [];
  const pool = await ensureDatabaseReady();
  if (!pool) return [];

  try {
    const result = await pool.query(
      `
        SELECT api_key, event_at, requests, tokens, failed, status_code, model
        FROM cpam_api_user_usage_events
        ORDER BY event_at DESC
      `
    );
    apiUserDbState.usageReadError = '';
    return (result.rows || []).map((row) => ({
      apiKey: String(row.api_key || '').trim(),
      timestampMs: normalizeUsageEventTimestampMs(row.event_at),
      requests: Number(row.requests) > 0 ? Math.floor(Number(row.requests)) : 1,
      tokens: Number(row.tokens) > 0 ? Math.floor(Number(row.tokens)) : 0,
      failed: Boolean(row.failed),
      model: typeof row.model === 'string' ? row.model.trim() : '',
      statusCode: Number.isFinite(Number(row.status_code)) ? Math.floor(Number(row.status_code)) : undefined,
    }));
  } catch (error) {
    const nextError = error instanceof Error ? error.message : String(error);
    if (nextError !== apiUserDbState.usageReadError) {
      console.warn(`[api-user-db] usage event read failed: ${nextError}`);
      apiUserDbState.usageReadError = nextError;
    }
    return [];
  }
};

const loadBackendUsagePayload = async () => {
  if (!apiUserManagementKey || !backendBaseUrl) {
    return null;
  }

  if (apiUserBackendUsageState.payload && Date.now() - apiUserBackendUsageState.loadedAtMs < apiUserUsageCacheMs) {
    return apiUserBackendUsageState.payload;
  }

  if (apiUserBackendUsageState.inFlight) {
    return apiUserBackendUsageState.inFlight;
  }

  const usageUrl = `${backendBaseUrl}${managementApiPrefix}/usage`;
  apiUserBackendUsageState.inFlight = (async () => {
    try {
      const response = await fetch(usageUrl, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${apiUserManagementKey}`,
          Accept: 'application/json',
        },
      });
      if (!response.ok) {
        throw new Error(`status ${response.status}`);
      }
      const payload = await response.json();
      apiUserBackendUsageState.payload = payload;
      apiUserBackendUsageState.snapshotsByApiKey = buildUsageSnapshotsFromManagementPayload(payload, Date.now());
      apiUserBackendUsageState.loadedAtMs = Date.now();
      apiUserBackendUsageState.lastError = '';
    } catch (error) {
      const nextError = error instanceof Error ? error.message : String(error);
      if (nextError !== apiUserBackendUsageState.lastError) {
        console.warn(`[api-user-usage] failed to fetch backend usage ${usageUrl}: ${nextError}`);
        apiUserBackendUsageState.lastError = nextError;
      }
    } finally {
      apiUserBackendUsageState.inFlight = null;
    }
    return apiUserBackendUsageState.payload;
  })();

  return apiUserBackendUsageState.inFlight;
};

const dedupeUsageDetails = (details) => {
  const seen = new Set();
  return details.filter((detail) => {
    const key = [
      String(detail?.timestamp || ''),
      String(detail?.source || ''),
      Number(detail?.auth_index) || 0,
      Number(detail?.tokens?.total_tokens) || 0,
      detail?.failed === true ? '1' : '0',
      Number(detail?.status_code) || 0,
    ].join('|');
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

const mergeUsagePayloads = (basePayload, overlayPayload) => {
  const baseUsage = basePayload?.usage && typeof basePayload.usage === 'object' ? basePayload.usage : basePayload;
  const overlayUsage =
    overlayPayload?.usage && typeof overlayPayload.usage === 'object' ? overlayPayload.usage : overlayPayload;
  const merged = {
    ...createEmptyUsageResponse(),
    ...(baseUsage && typeof baseUsage === 'object' ? structuredClone(baseUsage) : {}),
  };
  const mergedApis = merged.apis && typeof merged.apis === 'object' ? merged.apis : {};
  merged.apis = mergedApis;

  const overlayApis = overlayUsage?.apis && typeof overlayUsage.apis === 'object' ? overlayUsage.apis : {};
  Object.entries(overlayApis).forEach(([apiKey, overlayApiEntry]) => {
    const baseApiEntry = mergedApis[apiKey];
    const nextApiEntry = {
      ...(baseApiEntry && typeof baseApiEntry === 'object' ? baseApiEntry : {}),
      ...(overlayApiEntry && typeof overlayApiEntry === 'object' ? overlayApiEntry : {}),
      models: {
        ...((baseApiEntry &&
        typeof baseApiEntry === 'object' &&
        baseApiEntry.models &&
        typeof baseApiEntry.models === 'object'
          ? baseApiEntry.models
          : {})),
      },
    };
    const overlayModels =
      overlayApiEntry &&
      typeof overlayApiEntry === 'object' &&
      overlayApiEntry.models &&
      typeof overlayApiEntry.models === 'object'
        ? overlayApiEntry.models
        : {};
    Object.entries(overlayModels).forEach(([modelName, overlayModelEntry]) => {
      const baseModelEntry = nextApiEntry.models[modelName];
      const baseDetails =
        baseModelEntry && typeof baseModelEntry === 'object' && Array.isArray(baseModelEntry.details)
          ? baseModelEntry.details
          : [];
      const overlayDetails =
        overlayModelEntry && typeof overlayModelEntry === 'object' && Array.isArray(overlayModelEntry.details)
          ? overlayModelEntry.details
          : [];
      nextApiEntry.models[modelName] = {
        ...(baseModelEntry && typeof baseModelEntry === 'object' ? baseModelEntry : {}),
        ...(overlayModelEntry && typeof overlayModelEntry === 'object' ? overlayModelEntry : {}),
        details: dedupeUsageDetails([...baseDetails, ...overlayDetails]),
      };
    });
    mergedApis[apiKey] = nextApiEntry;
  });

  return recomputeUsageSummary(merged);
};

const buildManagementUsageResponse = async () => {
  const runtimeRows = getRuntimeUsageEventRows();
  const dbRows = await loadUsageEventRowsFromDatabase();
  const mergedLocalRows = [];
  const seenLocal = new Set();

  [...dbRows, ...runtimeRows].forEach((row) => {
    const signature = createUsageEventSignature(row.apiKey, row);
    if (seenLocal.has(signature)) return;
    seenLocal.add(signature);
    mergedLocalRows.push(row);
  });

  const localPayload = buildUsagePayloadFromEventRows(mergedLocalRows);
  const backendPayload = await loadBackendUsagePayload();
  const mergedUsage = selectManagementUsagePayload({
    backendPayload,
    localPayload,
    usageSources: apiUserUsageSources,
  });

  return {
    total_requests: mergedUsage.total_requests,
    success_count: mergedUsage.success_count,
    failure_count: mergedUsage.failure_count,
    failed_requests: mergedUsage.failure_count,
    total_tokens: mergedUsage.total_tokens,
    usage: mergedUsage,
  };
};

const extractImportedUsageRows = (payload) => {
  const rows = [];
  const eventsRecord = payload && typeof payload === 'object' ? payload.events : null;
  if (eventsRecord && typeof eventsRecord === 'object') {
    Object.entries(eventsRecord).forEach(([apiKey, events]) => {
      if (!Array.isArray(events)) return;
      events.forEach((event) => {
        const timestampMs = Number(event?.ts ?? event?.timestampMs ?? 0);
        if (!Number.isFinite(timestampMs) || timestampMs <= 0) return;
        rows.push({
          apiKey: String(apiKey || '').trim(),
          timestampMs,
          requests: Number(event?.req ?? event?.requests) > 0 ? Math.floor(Number(event.req ?? event.requests)) : 1,
          tokens: Number(event?.tok ?? event?.tokens) > 0 ? Math.floor(Number(event.tok ?? event.tokens)) : 0,
          failed: Boolean(event?.fail ?? event?.failed),
          model: typeof event?.model === 'string' ? event.model.trim() : '',
          statusCode:
            Number.isFinite(Number(event?.statusCode)) && Number(event.statusCode) > 0
              ? Math.floor(Number(event.statusCode))
              : undefined,
        });
      });
    });
  }

  const usagePayload = payload?.usage && typeof payload.usage === 'object' ? payload.usage : payload;
  const apis = usagePayload?.apis && typeof usagePayload.apis === 'object' ? usagePayload.apis : null;
  if (!apis) {
    return rows;
  }

  Object.entries(apis).forEach(([apiKey, apiEntry]) => {
    const models = apiEntry?.models && typeof apiEntry.models === 'object' ? apiEntry.models : {};
    Object.entries(models).forEach(([modelName, modelEntry]) => {
      const details = Array.isArray(modelEntry?.details) ? modelEntry.details : [];
      details.forEach((detail) => {
        const timestampMs = Date.parse(String(detail?.timestamp || ''));
        if (!Number.isFinite(timestampMs) || timestampMs <= 0) return;
        const totalTokens = Number(detail?.tokens?.total_tokens);
        rows.push({
          apiKey: String(apiKey || '').trim(),
          timestampMs,
          requests: 1,
          tokens: Number.isFinite(totalTokens) && totalTokens > 0 ? Math.floor(totalTokens) : 0,
          failed: detail?.failed === true,
          model: String(modelName || '').trim(),
          statusCode:
            Number.isFinite(Number(detail?.status_code)) && Number(detail.status_code) > 0
              ? Math.floor(Number(detail.status_code))
              : undefined,
        });
      });
    });
  });

  return rows;
};

const importManagementUsagePayload = async (payload) => {
  const rows = extractImportedUsageRows(payload).filter((row) => row.apiKey);
  if (!rows.length) {
    return { added: 0, skipped: 0, total_requests: 0, failed_requests: 0 };
  }

  const existingRows = getRuntimeUsageEventRows();
  const existingSignatures = new Set(existingRows.map((row) => createUsageEventSignature(row.apiKey, row)));
  let added = 0;
  let skipped = 0;
  let totalRequests = 0;
  let failedRequests = 0;

  rows.forEach((row) => {
    const signature = createUsageEventSignature(row.apiKey, row);
    if (existingSignatures.has(signature)) {
      skipped += 1;
      return;
    }
    existingSignatures.add(signature);
    added += 1;
    totalRequests += Number(row.requests) > 0 ? Number(row.requests) : 1;
    if (row.failed) failedRequests += 1;
    recordUsageEvent(row.apiKey, row);
  });

  apiUserBackendUsageState.loadedAtMs = 0;
  apiUserBackendUsageState.payload = null;
  apiUserBackendUsageState.snapshotsByApiKey = new Map();

  return {
    added,
    skipped,
    total_requests: totalRequests,
    failed_requests: failedRequests,
  };
};

const getUsageSnapshotByApiKey = async (apiKey, nowMs = Date.now()) => {
  const key = String(apiKey || '').trim();
  if (!key) return createEmptyUsageSnapshot();

  for (const source of apiUserUsageSources) {
    if (source === 'backend' && apiUserManagementKey && backendBaseUrl) {
      const backendSnapshots = await loadBackendUsageSnapshots(nowMs);
      const backendSnapshot = backendSnapshots.get(key);
      if (backendSnapshot) return backendSnapshot;
      continue;
    }
    if (source === 'db' && apiUserDbEnabled && databaseUrl) {
      const dbSnapshot = await loadUsageSnapshotFromDatabase(key, nowMs);
      if (dbSnapshot) return dbSnapshot;
      continue;
    }
    if (source === 'runtime') {
      const runtimeSnapshot = getRuntimeUsageSnapshotByApiKey(key, nowMs);
      if (runtimeSnapshot) return runtimeSnapshot;
    }
  }

  return createEmptyUsageSnapshot();
};

const shouldApplyQuotaForRequest = (pathname, method = 'GET') => {
  if (String(method).toUpperCase() === 'OPTIONS') return false;
  if (pathname === `${runtimeApiPrefix}/models`) return false;
  if (pathname.startsWith(`${runtimeApiPrefix}/models/`)) return false;
  return pathname.startsWith(`${runtimeApiPrefix}/`);
};

const buildQuotaExceededPayload = (limitKey, metric, used, limitValue) => ({
  error: 'quota_exceeded',
  message: `API key exceeds ${limitKey}`,
  limit_key: limitKey,
  metric,
  used,
  limit: limitValue,
});

const buildMissingApiKeyPayload = () => ({
  error: 'missing_api_key',
  message: 'API key is required',
});

const buildUnmanagedApiKeyPayload = () => ({
  error: 'api_key_unmanaged',
  message: 'API key is not managed by api-user-management policy',
});

const checkApiUserRuntimePolicy = async (policy, apiKey, pathname, method) => {
  const nowMs = Date.now();
  if (!policy.enabled) {
    return {
      blocked: true,
      statusCode: 403,
      payload: {
        error: 'api_key_disabled',
        message: 'API key is disabled by api-user-management policy',
      },
    };
  }
  if (policy.expiresAtMs > 0 && policy.expiresAtMs <= nowMs) {
    return {
      blocked: true,
      statusCode: 403,
      payload: {
        error: 'api_key_expired',
        message: 'API key is expired by api-user-management policy',
      },
    };
  }

  if (!shouldApplyQuotaForRequest(pathname, method)) {
    return { blocked: false };
  }

  const usage = await getUsageSnapshotByApiKey(apiKey, nowMs);
  const metric = policy.quotaMetric === 'requests' ? 'requests' : 'tokens';
  const used5h = metric === 'tokens' ? usage.tokens5h : usage.requests5h;
  const usedWeekly = metric === 'tokens' ? usage.tokensWeekly : usage.requestsWeekly;
  const usedTotal = metric === 'tokens' ? usage.tokensTotal : usage.requestsTotal;

  if (policy.limit5h > 0 && used5h >= policy.limit5h) {
    return {
      blocked: true,
      statusCode: 429,
      payload: buildQuotaExceededPayload('limit-5h', metric, used5h, policy.limit5h),
    };
  }
  if (policy.limitWeekly > 0 && usedWeekly >= policy.limitWeekly) {
    return {
      blocked: true,
      statusCode: 429,
      payload: buildQuotaExceededPayload('limit-weekly', metric, usedWeekly, policy.limitWeekly),
    };
  }
  if (policy.limitTotal > 0 && usedTotal >= policy.limitTotal) {
    return {
      blocked: true,
      statusCode: 429,
      payload: buildQuotaExceededPayload('limit-total', metric, usedTotal, policy.limitTotal),
    };
  }
  if (policy.quotaLimit > 0 && usedTotal >= policy.quotaLimit) {
    return {
      blocked: true,
      statusCode: 429,
      payload: buildQuotaExceededPayload('quota-limit', metric, usedTotal, policy.quotaLimit),
    };
  }

  return { blocked: false };
};

const extractResponseUsageTokens = (responseBuffer, responseHeaders) => {
  const contentType = String(responseHeaders['content-type'] || responseHeaders['Content-Type'] || '').toLowerCase();
  if (!contentType.includes('json')) return 0;
  try {
    const payload = JSON.parse(responseBuffer.toString('utf8'));
    const usage = payload && typeof payload === 'object' ? payload.usage : null;
    if (!usage || typeof usage !== 'object') return 0;
    const total = Number(usage.total_tokens);
    if (Number.isFinite(total) && total > 0) return Math.floor(total);
    const prompt = Number(usage.prompt_tokens);
    const completion = Number(usage.completion_tokens);
    const reasoning = Number(usage.reasoning_tokens);
    const cached = Number(usage.cached_tokens ?? usage.cache_tokens);
    const sum =
      (Number.isFinite(prompt) && prompt > 0 ? prompt : 0) +
      (Number.isFinite(completion) && completion > 0 ? completion : 0) +
      (Number.isFinite(reasoning) && reasoning > 0 ? reasoning : 0) +
      (Number.isFinite(cached) && cached > 0 ? cached : 0);
    return sum > 0 ? Math.floor(sum) : 0;
  } catch {
    return 0;
  }
};

const readRequestBody = (req) =>
  new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });

const buildNoStoreHeaders = () => ({
  'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0',
  Pragma: 'no-cache',
  Expires: '0',
  'Surrogate-Control': 'no-store',
});

const isManagementProxyPath = (pathname) =>
  pathname === managementApiPrefix ||
  pathname.startsWith(`${managementApiPrefix}/`) ||
  pathname === `${legacyApiPrefix}${managementApiPrefix}` ||
  pathname.startsWith(`${legacyApiPrefix}${managementApiPrefix}/`);

const isManagementStaticPath = (pathname, filePath) =>
  pathname === '/management.html' || filePath === managementPath || filePath === indexPath;

const writeJson = (res, statusCode, payload, options = {}) => {
  const data = JSON.stringify(payload);
  const cacheHeaders = options.noStore ? buildNoStoreHeaders() : { 'Cache-Control': 'no-cache' };
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    ...buildWebRevisionHeaders(),
    ...cacheHeaders,
    'Content-Length': Buffer.byteLength(data),
  });
  res.end(data);
};

const resolveProxyPath = (pathname) => {
  if (
    pathname === managementApiPrefix ||
    pathname.startsWith(`${managementApiPrefix}/`) ||
    pathname === runtimeApiPrefix ||
    pathname.startsWith(`${runtimeApiPrefix}/`)
  ) {
    return pathname;
  }
  if (
    pathname === `${legacyApiPrefix}${managementApiPrefix}` ||
    pathname.startsWith(`${legacyApiPrefix}${managementApiPrefix}/`) ||
    pathname === `${legacyApiPrefix}${runtimeApiPrefix}` ||
    pathname.startsWith(`${legacyApiPrefix}${runtimeApiPrefix}/`)
  ) {
    return pathname.slice(legacyApiPrefix.length) || '/';
  }
  return '';
};

const isResponsesProxyPath = (pathname) => pathname === `${runtimeApiPrefix}/responses`;

const isWebSocketUpgradeRequest = (req) => {
  const connection = getHeaderValue(req.headers.connection).toLowerCase();
  const upgrade = getHeaderValue(req.headers.upgrade).toLowerCase();
  if (upgrade !== 'websocket') return false;
  return connection
    .split(',')
    .map((value) => value.trim().toLowerCase())
    .includes('upgrade');
};

const buildRawHttpResponseHead = (statusCode, statusMessage, headers) => {
  const lines = [`HTTP/1.1 ${statusCode} ${statusMessage || http.STATUS_CODES[statusCode] || ''}`];
  for (const [key, value] of Object.entries(headers || {})) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) {
      value.forEach((entry) => {
        lines.push(`${key}: ${entry}`);
      });
      continue;
    }
    lines.push(`${key}: ${value}`);
  }
  lines.push('', '');
  return lines.join('\r\n');
};

const streamNodeResponseBody = async (response) => {
  const chunks = [];
  for await (const chunk of response) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
};

const proxyStreamingFetchResponse = async (upstreamResponse, res, headers) => {
  delete headers['content-length'];
  res.writeHead(upstreamResponse.status, headers);

  if (!upstreamResponse.body) {
    res.end();
    return;
  }

  await new Promise((resolve, reject) => {
    const upstreamBody = Readable.fromWeb(upstreamResponse.body);

    const settle = (error) => {
      res.off('close', handleClose);
      res.off('finish', handleFinish);
      upstreamBody.off('error', handleError);
      if (error) {
        reject(error);
        return;
      }
      resolve();
    };

    const handleClose = () => {
      if (!upstreamBody.destroyed) upstreamBody.destroy();
      settle();
    };
    const handleFinish = () => settle();
    const handleError = (error) => {
      if (!res.destroyed) res.destroy(error);
      settle(error);
    };

    res.once('close', handleClose);
    res.once('finish', handleFinish);
    upstreamBody.once('error', handleError);
    upstreamBody.pipe(res);
  });
};

const writeUpgradeFailure = (socket, statusCode, payload) => {
  const body = Buffer.from(
    JSON.stringify(payload),
    'utf8'
  );
  socket.write(
    buildRawHttpResponseHead(statusCode, http.STATUS_CODES[statusCode], {
      'content-type': 'application/json; charset=utf-8',
      'content-length': String(body.length),
      connection: 'close',
      ...Object.fromEntries(Object.entries(buildWebRevisionHeaders()).map(([key, value]) => [key.toLowerCase(), value]))
    })
  );
  socket.write(body);
  socket.end();
};

const proxyBackendUpgrade = (req, socket, head, requestUrl, pathname) => {
  if (!backendBase) {
    writeUpgradeFailure(socket, 502, {
      error: 'Backend is not configured',
      hint: 'Set BACKEND_BASE_URL, e.g. BACKEND_BASE_URL=http://host.docker.internal:8317',
      path: pathname,
    });
    return;
  }

  const targetUrl = new URL(requestUrl, backendBase);
  const client = targetUrl.protocol === 'https:' ? https : http;
  const upstreamHeaders = { ...req.headers, host: targetUrl.host };
  if (backendRuntimeApiKey && pathname.startsWith(`${runtimeApiPrefix}/`)) {
    upstreamHeaders.authorization = `Bearer ${backendRuntimeApiKey}`;
    delete upstreamHeaders['x-api-key'];
    delete upstreamHeaders['api-key'];
  }

  const upstreamRequest = client.request(targetUrl, {
    method: req.method || 'GET',
    headers: upstreamHeaders,
  });

  const fail = (statusCode, payload) => {
    if (socket.destroyed) return;
    writeUpgradeFailure(socket, statusCode, payload);
  };

  upstreamRequest.on('upgrade', (upstreamResponse, upstreamSocket, upstreamHead) => {
    const responseHeaders = { ...upstreamResponse.headers };
    delete responseHeaders['transfer-encoding'];
    socket.write(
      buildRawHttpResponseHead(
        upstreamResponse.statusCode || 101,
        upstreamResponse.statusMessage || 'Switching Protocols',
        responseHeaders
      )
    );
    if (upstreamHead?.length) {
      socket.write(upstreamHead);
    }
    if (head?.length) {
      upstreamSocket.write(head);
    }

    socket.pipe(upstreamSocket);
    upstreamSocket.pipe(socket);

    socket.on('error', () => {
      upstreamSocket.destroy();
    });
    upstreamSocket.on('error', () => {
      socket.destroy();
    });
  });

  upstreamRequest.on('response', async (upstreamResponse) => {
    try {
      const body = await streamNodeResponseBody(upstreamResponse);
      const headers = {
        ...upstreamResponse.headers,
        'content-length': String(body.length),
        connection: 'close',
      };
      delete headers['transfer-encoding'];
      socket.write(
        buildRawHttpResponseHead(
          upstreamResponse.statusCode || 502,
          upstreamResponse.statusMessage || http.STATUS_CODES[upstreamResponse.statusCode || 502],
          headers
        )
      );
      socket.write(body);
      socket.end();
    } catch (error) {
      fail(502, {
        error: 'Failed to reach backend',
        target: targetUrl.toString(),
        details: error instanceof Error ? error.message : String(error),
      });
    }
  });

  upstreamRequest.on('error', (error) => {
    fail(502, {
      error: 'Failed to reach backend',
      target: targetUrl.toString(),
      details: error instanceof Error ? error.message : String(error),
    });
  });

  upstreamRequest.end();
};

const isCustomManagementUsagePath = (pathname) =>
  pathname === `${managementApiPrefix}/usage` ||
  pathname === `${managementApiPrefix}/usage/export` ||
  pathname === `${managementApiPrefix}/usage/import`;

const isCustomApiUserManagementPath = (pathname) => pathname === `${managementApiPrefix}/api-user-management/users`;

const isManagementRequestAuthorized = (headers) => {
  if (!apiUserManagementKey) return false;
  return extractApiKeyFromHeaders(headers) === apiUserManagementKey;
};

const handleCustomManagementUsageRequest = async (req, res, pathname) => {
  if (!apiUserManagementKey) {
    return false;
  }

  if (!isManagementRequestAuthorized(req.headers)) {
    writeJson(res, 401, { error: 'missing management key' });
    return true;
  }

  const method = String(req.method || 'GET').toUpperCase();
  if (pathname === `${managementApiPrefix}/usage`) {
    if (method !== 'GET') {
      writeJson(res, 405, { error: 'method_not_allowed' });
      return true;
    }
    const payload = await buildManagementUsageResponse();
    writeJson(res, 200, payload);
    return true;
  }

  if (pathname === `${managementApiPrefix}/usage/export`) {
    if (method !== 'GET') {
      writeJson(res, 405, { error: 'method_not_allowed' });
      return true;
    }
    const payload = await buildManagementUsageResponse();
    writeJson(res, 200, {
      version: 1,
      exported_at: new Date().toISOString(),
      usage: payload.usage,
      events: buildRuntimeUsageExportEvents(),
    });
    return true;
  }

  if (pathname === `${managementApiPrefix}/usage/import`) {
    if (method !== 'POST') {
      writeJson(res, 405, { error: 'method_not_allowed' });
      return true;
    }
    const body = await readRequestBody(req);
    const payload = parseRequestJson(body, req.headers);
    if (!payload) {
      writeJson(res, 400, { error: 'invalid_json' });
      return true;
    }
    const result = await importManagementUsagePayload(payload);
    writeJson(res, 200, result);
    return true;
  }

  return false;
};

const handleCustomApiUserManagementRequest = async (req, res, pathname) => {
  if (!isCustomApiUserManagementPath(pathname)) {
    return false;
  }

  if (!apiUserManagementKey) {
    writeJson(res, 401, { error: 'missing management key' });
    return true;
  }

  if (!isManagementRequestAuthorized(req.headers)) {
    writeJson(res, 401, { error: 'invalid management key' });
    return true;
  }

  if (!apiUserConfigPath) {
    writeJson(res, 500, { error: 'api_user_config_unavailable' });
    return true;
  }

  const method = String(req.method || 'GET').toUpperCase();
  try {
    if (method === 'GET') {
      const users = parseApiManagedUsersFromConfig(readApiUserConfigYaml());
      writeJson(res, 200, {
        users,
        syncedApiKeys: getEnabledApiKeysFromUsers(users),
        source: 'cpamc-web',
      });
      return true;
    }

    if (method === 'PUT') {
      const body = await readRequestBody(req);
      const payload = parseRequestJson(body, req.headers);
      const users = Array.isArray(payload) ? payload : Array.isArray(payload?.users) ? payload.users : null;
      if (!users) {
        writeJson(res, 400, { error: 'invalid_users_payload' });
        return true;
      }
      const result = saveApiManagedUsersToConfig(users);
      writeJson(res, 200, result);
      return true;
    }

    writeJson(res, 405, { error: 'method_not_allowed' });
    return true;
  } catch (error) {
    writeJson(res, 500, {
      error: 'api_user_management_failed',
      details: error instanceof Error ? error.message : String(error),
    });
    return true;
  }
};

const proxyBackendRequest = async (req, res, requestUrl, pathname) => {
  const targetUrl = `${backendBaseUrl}${requestUrl}`;
  const method = req.method || 'GET';
  const incomingHeaders = { ...req.headers };
  delete incomingHeaders.host;
  delete incomingHeaders.connection;
  delete incomingHeaders['content-length'];
  const apiKey = extractApiKeyFromHeaders(req.headers);
  const policy = getApiUserPolicyByApiKey(apiKey);
  const allowedModels = getAllowedModelsForApiKey(apiKey);
  const requireManagedRuntimeApiKey = Boolean(apiUserConfigPath) && pathname.startsWith(`${runtimeApiPrefix}/`);

  if (requireManagedRuntimeApiKey && !apiKey) {
    writeJson(res, 401, buildMissingApiKeyPayload());
    return;
  }

  if (requireManagedRuntimeApiKey && !policy) {
    writeJson(res, 403, buildUnmanagedApiKeyPayload());
    return;
  }

  if (backendRuntimeApiKey && pathname.startsWith(`${runtimeApiPrefix}/`)) {
    incomingHeaders.authorization = `Bearer ${backendRuntimeApiKey}`;
    delete incomingHeaders['x-api-key'];
    delete incomingHeaders['api-key'];
  }

  let body;
  if (!['GET', 'HEAD'].includes(method.toUpperCase())) {
    body = await readRequestBody(req);
  }

  if (policy && pathname.startsWith(`${runtimeApiPrefix}/`)) {
    const policyCheck = await checkApiUserRuntimePolicy(policy, apiKey, pathname, method);
    if (policyCheck.blocked) {
      writeJson(res, policyCheck.statusCode, policyCheck.payload);
      return;
    }
  }

  if (allowedModels && pathname.startsWith(`${runtimeApiPrefix}/`) && pathname !== `${runtimeApiPrefix}/models`) {
    if (pathname.startsWith(`${runtimeApiPrefix}/models/`)) {
      const modelInPath = decodeURIComponent(pathname.slice(`${runtimeApiPrefix}/models/`.length)).trim();
      if (modelInPath && !allowedModels.has(modelInPath)) {
        writeJson(res, 403, {
          error: 'model_not_allowed',
          message: `API key is not allowed to use model: ${modelInPath}`,
        });
        return;
      }
    } else {
      const jsonPayload = parseRequestJson(body, req.headers);
      const requestedModel = resolveRequestedModel(jsonPayload);
      if (requestedModel && !allowedModels.has(requestedModel)) {
        writeJson(res, 403, {
          error: 'model_not_allowed',
          message: `API key is not allowed to use model: ${requestedModel}`,
        });
        return;
      }
    }
  }

  let upstreamResponse;
  try {
    upstreamResponse = await fetch(targetUrl, {
      method,
      headers: incomingHeaders,
      body,
      redirect: 'manual',
    });
  } catch (error) {
    writeJson(res, 502, {
      error: 'Failed to reach backend',
      target: targetUrl,
      details: error instanceof Error ? error.message : String(error),
    });
    return;
  }

  const headers = {};
  upstreamResponse.headers.forEach((value, key) => {
    if (key.toLowerCase() === 'transfer-encoding') return;
    headers[key.toLowerCase()] = value;
  });
  if (isManagementProxyPath(pathname)) {
    Object.assign(headers, Object.fromEntries(
      Object.entries(buildNoStoreHeaders()).map(([key, value]) => [key.toLowerCase(), value])
    ));
  } else {
    headers['cache-control'] = headers['cache-control'] || 'no-cache';
  }
  Object.assign(headers, Object.fromEntries(
    Object.entries(buildWebRevisionHeaders()).map(([key, value]) => [key.toLowerCase(), value])
  ));

  if (isResponsesProxyPath(pathname)) {
    await proxyStreamingFetchResponse(upstreamResponse, res, headers);
    return;
  }

  let responseBuffer = Buffer.from(await upstreamResponse.arrayBuffer());

  if (allowedModels && pathname === `${runtimeApiPrefix}/models` && upstreamResponse.ok) {
    const responseContentType = upstreamResponse.headers.get('content-type') || '';
    if (responseContentType.toLowerCase().includes('json')) {
      try {
        const payload = JSON.parse(responseBuffer.toString('utf8'));
        if (payload && typeof payload === 'object' && Array.isArray(payload.data)) {
          payload.data = payload.data.filter((item) => {
            const id = item && typeof item === 'object' ? String(item.id || '').trim() : '';
            return id ? allowedModels.has(id) : false;
          });
          responseBuffer = Buffer.from(JSON.stringify(payload));
          headers['content-type'] = 'application/json; charset=utf-8';
        }
      } catch {
        // Keep the original upstream response when payload is not valid JSON.
      }
    }
  }

  headers['content-length'] = String(responseBuffer.length);
  res.writeHead(upstreamResponse.status, headers);
  res.end(responseBuffer);

  if (policy && shouldApplyQuotaForRequest(pathname, method)) {
    const jsonPayload = parseRequestJson(body, req.headers);
    const requestedModel = resolveRequestedModel(jsonPayload);
    const tokens = extractResponseUsageTokens(responseBuffer, headers);
    recordUsageEvent(apiKey, {
      timestampMs: Date.now(),
      requests: 1,
      tokens,
      failed: !upstreamResponse.ok,
      statusCode: upstreamResponse.status,
      model: requestedModel,
    });
  }
};

const serveStatic = (pathname, res) => {
  const normalizedPath = pathname === '/' ? '/index.html' : pathname;
  const safeRelativePath = path.normalize(normalizedPath).replace(/^(\.\.[/\\])+/, '');
  let filePath = path.join(rootDir, safeRelativePath);

  if (!filePath.startsWith(rootDir) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = indexPath;
  }

  const ext = path.extname(filePath).toLowerCase();
  const contentType = contentTypeByExt[ext] || 'application/octet-stream';

  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(500, {
        'Content-Type': 'text/plain; charset=utf-8',
        ...buildWebRevisionHeaders(),
      });
      res.end('Internal Server Error');
      return;
    }
    const cacheHeaders = isManagementStaticPath(pathname, filePath)
      ? buildNoStoreHeaders()
      : { 'Cache-Control': 'no-cache' };
    res.writeHead(200, {
      'Content-Type': contentType,
      ...buildWebRevisionHeaders(),
      ...cacheHeaders,
    });
    res.end(data);
  });
};

if (apiUserDbEnabled && databaseUrl) {
  void ensureDatabaseReady();
}
if (apiUserConfigPath) {
  loadApiUserPolicies();
  void refreshTelegramRuntime();
  setInterval(() => {
    void refreshTelegramRuntime();
  }, TELEGRAM_RUNTIME_REFRESH_MS);
}

const server = http.createServer(async (req, res) => {
  const requestUrl = req.url || '/';
  const pathname = requestUrl.split('?')[0].split('#')[0];

  if (pathname === `${legacyApiPrefix}/health`) {
    writeJson(res, 200, {
      status: 'ok',
      service: 'cpamc-web',
      backendConfigured: Boolean(backendBaseUrl),
      backendBaseUrl: backendBaseUrl || null,
      telegramMode: telegramRuntimeState.mode,
      proxyPrefixes: [managementApiPrefix, runtimeApiPrefix],
      compatPrefixes: [`${legacyApiPrefix}${managementApiPrefix}`, `${legacyApiPrefix}${runtimeApiPrefix}`],
      timestamp: new Date().toISOString(),
    });
    return;
  }

  const telegramHandled = await handleTelegramWebhookRequest(req, res, pathname);
  if (telegramHandled) {
    return;
  }

  const resolvedProxyPath = resolveProxyPath(pathname);
  if (resolvedProxyPath) {
    if (isCustomApiUserManagementPath(resolvedProxyPath)) {
      const handled = await handleCustomApiUserManagementRequest(req, res, resolvedProxyPath);
      if (handled) {
        return;
      }
    }
    if (isCustomManagementUsagePath(resolvedProxyPath)) {
      const handled = await handleCustomManagementUsageRequest(req, res, resolvedProxyPath);
      if (handled) {
        return;
      }
    }
    if (!backendBaseUrl) {
      writeJson(res, 502, {
        error: 'Backend is not configured',
        hint: 'Set BACKEND_BASE_URL, e.g. BACKEND_BASE_URL=http://host.docker.internal:8317',
        path: pathname,
      });
      return;
    }
    const normalizedRequestUrl =
      resolvedProxyPath === pathname ? requestUrl : `${resolvedProxyPath}${requestUrl.slice(pathname.length)}`;
    await proxyBackendRequest(req, res, normalizedRequestUrl, resolvedProxyPath);
    return;
  }

  serveStatic(pathname, res);
});

server.on('upgrade', async (req, socket, head) => {
  try {
    const responsesWebSocketProxy = await loadResponsesWebSocketProxy();
    if (!responsesWebSocketProxy.isResponsesWebSocketUpgrade(req)) {
      socket.destroy();
      return;
    }

    await responsesWebSocketProxy.handleResponsesWebSocketUpgrade({
      req,
      socket,
      head,
      backendBaseUrl,
      backendRuntimeApiKey,
      runtimeApiPrefix,
      extractApiKeyFromHeaders,
      getApiUserPolicyByApiKey,
      getAllowedModelsForApiKey,
      checkApiUserRuntimePolicy,
      recordUsageEvent,
      requireManagedApiKey: Boolean(apiUserConfigPath),
    });
  } catch {
    socket.destroy();
  }
});

server.listen(port, '0.0.0.0', () => {
  const backendInfo = backendBaseUrl
    ? `proxying ${managementApiPrefix} & ${runtimeApiPrefix} (+ legacy ${legacyApiPrefix} prefix) -> ${backendBaseUrl}`
    : 'backend proxy disabled';
  const policyInfo = apiUserConfigPath ? `api-user policy from ${apiUserConfigPath}` : 'api-user policy disabled';
  const usageInfo = `api-user usage sources [${apiUserUsageSources.join(',')}]`;
  const dbInfo = apiUserDbEnabled && databaseUrl ? 'api-user db enabled' : 'api-user db disabled';
  const storeInfo = apiUserUsageStorePath ? `api-user usage store ${apiUserUsageStorePath}` : 'api-user usage store disabled';
  const telegramInfo = apiUserConfigPath ? `telegram runtime ${telegramRuntimeState.mode}` : 'telegram runtime disabled';
  console.log(
    `CPAMC web container is running at http://0.0.0.0:${port} (${backendInfo}; ${policyInfo}; ${usageInfo}; ${dbInfo}; ${storeInfo}; ${telegramInfo})`
  );
});

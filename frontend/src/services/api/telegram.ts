import { parseDocument } from 'yaml';
import { configFileApi } from './configFile';
import type { TgCommandTemplates, TgModuleConfig } from '@/types';

const TG_SECTION_KEY = 'telegram-bot-management';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const toStringArray = (value: unknown): string[] => {
  if (!Array.isArray(value)) return [];
  return value.map((item) => String(item ?? '').trim()).filter(Boolean);
};

const normalizeBoolean = (value: unknown, fallback: boolean) => {
  if (value === undefined || value === null) return fallback;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  if (typeof value === 'string') {
    const text = value.trim().toLowerCase();
    if (['1', 'true', 'on', 'yes', 'y'].includes(text)) return true;
    if (['0', 'false', 'off', 'no', 'n'].includes(text)) return false;
  }
  return fallback;
};

const defaultTemplates = (): TgCommandTemplates => ({
  addAccount:
    '/api_add <name> <api_key> [remark] [valid_days] [limit_5h] [limit_weekly] [limit_total] [models_csv]',
  queryRemainingTime: '/api_left_time <name_or_api_key>',
  queryRemainingUsage: '/api_left_usage <name_or_api_key>',
});

const createDefaultConfig = (): TgModuleConfig => ({
  enabled: false,
  botToken: '',
  webhookUrl: '',
  allowedChatIds: [],
  commandPrefix: '/api',
  templates: defaultTemplates(),
  updatedAt: undefined,
});

const parseConfigFromYaml = (yaml: string): TgModuleConfig => {
  const doc = parseDocument(yaml || '{}');
  if (doc.errors.length) {
    throw new Error(doc.errors[0]?.message ?? 'config.yaml parse failed');
  }

  const root = doc.toJS() as unknown;
  if (!isRecord(root)) return createDefaultConfig();

  const sectionRaw = root[TG_SECTION_KEY] ?? root.telegram ?? root['telegram-bot'];
  if (!isRecord(sectionRaw)) return createDefaultConfig();

  const templatesRaw = isRecord(sectionRaw.templates) ? sectionRaw.templates : {};
  const defaults = defaultTemplates();

  return {
    enabled: normalizeBoolean(sectionRaw.enabled, false),
    botToken: String(sectionRaw['bot-token'] ?? sectionRaw.botToken ?? '').trim(),
    webhookUrl: String(sectionRaw['webhook-url'] ?? sectionRaw.webhookUrl ?? '').trim(),
    allowedChatIds: toStringArray(sectionRaw['allowed-chat-ids'] ?? sectionRaw.allowedChatIds),
    commandPrefix: String(sectionRaw['command-prefix'] ?? sectionRaw.commandPrefix ?? '/api').trim() || '/api',
    templates: {
      addAccount:
        String(templatesRaw['add-account'] ?? templatesRaw.addAccount ?? defaults.addAccount).trim() ||
        defaults.addAccount,
      queryRemainingTime:
        String(
          templatesRaw['query-remaining-time'] ?? templatesRaw.queryRemainingTime ?? defaults.queryRemainingTime
        ).trim() || defaults.queryRemainingTime,
      queryRemainingUsage:
        String(
          templatesRaw['query-remaining-usage'] ?? templatesRaw.queryRemainingUsage ?? defaults.queryRemainingUsage
        ).trim() || defaults.queryRemainingUsage,
    },
    updatedAt: String(sectionRaw['updated-at'] ?? sectionRaw.updatedAt ?? '').trim() || undefined,
  };
};

const serializeYamlWithConfig = (yaml: string, config: TgModuleConfig): string => {
  const doc = parseDocument(yaml || '{}');
  if (doc.errors.length) {
    throw new Error(doc.errors[0]?.message ?? 'config.yaml parse failed');
  }

  const now = new Date().toISOString();
  doc.set(TG_SECTION_KEY, {
    version: 1,
    enabled: Boolean(config.enabled),
    'bot-token': config.botToken?.trim() || undefined,
    'webhook-url': config.webhookUrl?.trim() || undefined,
    'allowed-chat-ids': Array.from(new Set(config.allowedChatIds.map((item) => item.trim()).filter(Boolean))),
    'command-prefix': config.commandPrefix.trim() || '/api',
    templates: {
      'add-account': config.templates.addAccount.trim(),
      'query-remaining-time': config.templates.queryRemainingTime.trim(),
      'query-remaining-usage': config.templates.queryRemainingUsage.trim(),
    },
    'updated-at': now,
  });

  return doc.toString({ indent: 2, lineWidth: 120, minContentWidth: 0 });
};

export const telegramApi = {
  getDefaultConfig: createDefaultConfig,

  async getConfig(): Promise<TgModuleConfig> {
    const yaml = await configFileApi.fetchConfigYaml();
    return parseConfigFromYaml(yaml);
  },

  async saveConfig(config: TgModuleConfig): Promise<TgModuleConfig> {
    const current = await configFileApi.fetchConfigYaml();
    const next = serializeYamlWithConfig(current, config);
    await configFileApi.saveConfigYaml(next);
    return parseConfigFromYaml(next);
  },
};

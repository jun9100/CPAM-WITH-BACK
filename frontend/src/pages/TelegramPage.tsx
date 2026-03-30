import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { apiUsersApi, telegramApi } from '@/services/api';
import { copyToClipboard } from '@/utils/clipboard';
import {
  API_USER_DEFAULT_LIMIT_5H,
  API_USER_DEFAULT_LIMIT_TOTAL,
  API_USER_DEFAULT_LIMIT_WEEKLY,
  API_USER_DEFAULT_QUOTA_LIMIT,
  API_USER_DEFAULT_QUOTA_METRIC,
  API_USER_DEFAULT_VALID_DAYS,
} from '@/utils/constants';
import { deriveApiUserExpiresAt } from '@/utils/apiUserValidity';
import { useAuthStore, useNotificationStore, useUsageStatsStore, USAGE_STATS_STALE_TIME_MS } from '@/stores';
import { buildCandidateUsageSourceIds, extractTotalTokens } from '@/utils/usage';
import type { ApiManagedUser, TgModuleConfig } from '@/types';
import styles from './TelegramPage.module.scss';

const normalizeConfigForCompare = (config: TgModuleConfig) =>
  JSON.stringify({
    enabled: Boolean(config.enabled),
    botToken: String(config.botToken ?? '').trim(),
    webhookUrl: String(config.webhookUrl ?? '').trim(),
    allowedChatIds: Array.from(new Set(config.allowedChatIds.map((item) => item.trim()).filter(Boolean))).sort(),
    commandPrefix: String(config.commandPrefix ?? '').trim() || '/api',
    templates: {
      addAccount: String(config.templates.addAccount ?? '').trim(),
      queryRemainingTime: String(config.templates.queryRemainingTime ?? '').trim(),
      queryRemainingUsage: String(config.templates.queryRemainingUsage ?? '').trim(),
    },
  });

const parseChatIds = (input: string): string[] =>
  Array.from(
    new Set(
      input
        .split(/[\n,\s]+/)
        .map((item) => item.trim())
        .filter(Boolean)
    )
  );

const buildDefaultTemplates = () => ({
  addAccount:
    '/api_add <name> <api_key> [remark] [valid_days] [limit_5h] [limit_weekly] [limit_total] [models_csv]',
  queryRemainingTime: '/api_left_time <name_or_api_key>',
  queryRemainingUsage: '/api_left_usage <name_or_api_key>',
});

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

const tokenizeCommand = (command: string): string[] => {
  const regex = /"([^"]*)"|'([^']*)'|(\S+)/g;
  const result: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = regex.exec(command)) !== null) {
    result.push((match[1] ?? match[2] ?? match[3] ?? '').trim());
  }
  return result.filter(Boolean);
};

const getUsageMetricValue = (user: ApiManagedUser, requests: number, tokens: number): number =>
  user.quotaMetric === 'tokens' ? tokens : requests;

const resolveDetailTimestamp = (detail: { __timestampMs?: number; timestamp: string }): number => {
  if (typeof detail.__timestampMs === 'number' && Number.isFinite(detail.__timestampMs)) {
    return detail.__timestampMs;
  }
  return Date.parse(detail.timestamp);
};

const countUsageBySource = (
  details: Array<{
    source: string;
    __apiKey?: string;
    timestamp: string;
    __timestampMs?: number;
    tokens: { total_tokens: number };
  }>,
  sourceIds: Set<string>,
  startMs?: number
) => {
  const now = Date.now();
  let requests = 0;
  let tokens = 0;

  details.forEach((detail) => {
    const sourceId = detail.__apiKey || detail.source;
    if (!sourceIds.has(sourceId)) return;
    const timestamp = resolveDetailTimestamp(detail);
    if (!Number.isFinite(timestamp)) return;
    if (typeof startMs === 'number' && (timestamp < startMs || timestamp > now)) return;

    requests += 1;
    tokens += extractTotalTokens(detail);
  });

  return { requests, tokens };
};

const parseModelsCsv = (raw: string | undefined): string[] | undefined => {
  const text = String(raw ?? '').trim();
  if (!text) return undefined;
  const list = Array.from(
    new Set(
      text
        .split(/[|,]/)
        .map((item) => item.trim())
        .filter(Boolean)
    )
  );
  return list.length ? list : undefined;
};

export function TelegramPage() {
  const { t } = useTranslation();
  const showNotification = useNotificationStore((state) => state.showNotification);
  const showConfirmation = useNotificationStore((state) => state.showConfirmation);
  const connectionStatus = useAuthStore((state) => state.connectionStatus);
  const loadUsageStats = useUsageStatsStore((state) => state.loadUsageStats);

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [executing, setExecuting] = useState(false);
  const [error, setError] = useState('');
  const [config, setConfig] = useState<TgModuleConfig | null>(null);
  const [savedSnapshot, setSavedSnapshot] = useState('');
  const [commandInput, setCommandInput] = useState('');
  const [commandOutput, setCommandOutput] = useState('');

  const isConnected = connectionStatus === 'connected';

  const loadConfig = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const loaded = await telegramApi.getConfig();
      setConfig(loaded);
      setSavedSnapshot(normalizeConfigForCompare(loaded));
    } catch (loadError: unknown) {
      const message = loadError instanceof Error ? loadError.message : '';
      setError(message || t('telegram_module.load_failed', { defaultValue: '加载 TG 模块配置失败' }));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  const dirty = useMemo(() => {
    if (!config) return false;
    return normalizeConfigForCompare(config) !== savedSnapshot;
  }, [config, savedSnapshot]);

  const commandPrefix = useMemo(() => {
    const raw = config?.commandPrefix?.trim() || '/api';
    const prefix = raw.startsWith('/') ? raw : `/${raw}`;
    return prefix.replace(/\s+/g, '');
  }, [config?.commandPrefix]);

  const commandSamples = useMemo(
    () => ({
      add: `${commandPrefix}_add alice sk-xxxxx 客户A ${API_USER_DEFAULT_VALID_DAYS} ${API_USER_DEFAULT_LIMIT_5H} ${API_USER_DEFAULT_LIMIT_WEEKLY} ${API_USER_DEFAULT_LIMIT_TOTAL} gpt-4o,claude-3-7-sonnet`,
      time: `${commandPrefix}_left_time alice`,
      usage: `${commandPrefix}_left_usage alice`,
    }),
    [commandPrefix]
  );

  const copyText = async (text: string) => {
    const copied = await copyToClipboard(text);
    showNotification(
      copied
        ? t('notification.link_copied', { defaultValue: '已复制' })
        : t('notification.copy_failed', { defaultValue: '复制失败' }),
      copied ? 'success' : 'error'
    );
  };

  const handleSave = async () => {
    if (!config) return;

    setSaving(true);
    try {
      const payload: TgModuleConfig = {
        ...config,
        commandPrefix,
        allowedChatIds: Array.from(new Set(config.allowedChatIds.map((item) => item.trim()).filter(Boolean))),
        templates: {
          addAccount: config.templates.addAccount.trim(),
          queryRemainingTime: config.templates.queryRemainingTime.trim(),
          queryRemainingUsage: config.templates.queryRemainingUsage.trim(),
        },
      };

      const saved = await telegramApi.saveConfig(payload);
      setConfig(saved);
      setSavedSnapshot(normalizeConfigForCompare(saved));
      showNotification(t('telegram_module.save_success', { defaultValue: 'TG 模块配置已保存' }), 'success');
    } catch (saveError: unknown) {
      const message = saveError instanceof Error ? saveError.message : '';
      showNotification(
        `${t('telegram_module.save_failed', { defaultValue: '保存 TG 模块配置失败' })}${message ? `: ${message}` : ''}`,
        'error'
      );
    } finally {
      setSaving(false);
    }
  };

  const handleDiscard = () => {
    if (!dirty) return;
    showConfirmation({
      title: t('telegram_module.discard_title', { defaultValue: '放弃 TG 配置改动' }),
      message: t('telegram_module.discard_confirm', {
        defaultValue: '将恢复到最近一次加载/保存状态，是否继续？',
      }),
      variant: 'secondary',
      onConfirm: () => {
        void loadConfig();
      },
    });
  };

  const executeCommand = async () => {
    if (!config) return;

    const tokens = tokenizeCommand(commandInput);
    if (!tokens.length) {
      setCommandOutput(
        t('telegram_module.command_empty', {
          defaultValue: '请输入命令，例如：/api_add alice sk-xxxx 客户A 30 0 0 0 gpt-4o,claude-3-7-sonnet',
        })
      );
      return;
    }

    const [command, ...args] = tokens;
    const cmdAdd = `${commandPrefix}_add`;
    const cmdLeftTime = `${commandPrefix}_left_time`;
    const cmdLeftUsage = `${commandPrefix}_left_usage`;

    setExecuting(true);
    try {
      if (command === cmdAdd) {
        if (args.length < 2) {
          setCommandOutput(
            t('telegram_module.command_add_usage', {
              defaultValue:
                '参数不足。用法：{{command}} <name> <api_key> [remark] [valid_days] [limit_5h] [limit_weekly] [limit_total] [models_csv]',
              command: cmdAdd,
            })
          );
          return;
        }

        const [nameRaw, apiKeyRaw, remark, validDaysRaw, limit5hRaw, limitWeeklyRaw, limitTotalRaw, modelsCsvRaw] =
          args;
        const name = nameRaw.trim();
        const apiKey = apiKeyRaw.trim();
        const availableModels = parseModelsCsv(modelsCsvRaw);
        if (!name || !apiKey) {
          setCommandOutput(
            t('telegram_module.command_add_invalid', {
              defaultValue: '新增失败：name 和 api_key 不能为空。',
            })
          );
          return;
        }

        const now = new Date().toISOString();
        const validDays = validDaysRaw === undefined ? API_USER_DEFAULT_VALID_DAYS : Number(validDaysRaw);
        const limit5h = limit5hRaw === undefined ? API_USER_DEFAULT_LIMIT_5H : Number(limit5hRaw);
        const limitWeekly = limitWeeklyRaw === undefined ? API_USER_DEFAULT_LIMIT_WEEKLY : Number(limitWeeklyRaw);
        const limitTotal = limitTotalRaw === undefined ? API_USER_DEFAULT_LIMIT_TOTAL : Number(limitTotalRaw);
        const users = await apiUsersApi.list();
        const duplicated = users.some((user) => user.apiKey.trim() === apiKey.trim());
        if (duplicated) {
          setCommandOutput(
            t('telegram_module.command_add_duplicated', {
              defaultValue: '新增失败：API Key 已存在。',
            })
          );
          return;
        }

        const nextUsers: ApiManagedUser[] = [
          ...users,
          {
            id: `tg-${Date.now()}`,
            name,
            remark: (remark ?? '').trim() || undefined,
            apiKey,
            availableModels,
            enabled: true,
            quotaMetric: API_USER_DEFAULT_QUOTA_METRIC,
            quotaLimit: API_USER_DEFAULT_QUOTA_LIMIT,
            limit5h: Number.isFinite(limit5h) && limit5h >= 0 ? Math.floor(limit5h) : API_USER_DEFAULT_LIMIT_5H,
            limitWeekly:
              Number.isFinite(limitWeekly) && limitWeekly >= 0
                ? Math.floor(limitWeekly)
                : API_USER_DEFAULT_LIMIT_WEEKLY,
            limitTotal:
              Number.isFinite(limitTotal) && limitTotal >= 0 ? Math.floor(limitTotal) : API_USER_DEFAULT_LIMIT_TOTAL,
            validDays:
              Number.isFinite(validDays) && validDays >= 0
                ? Math.floor(validDays)
                : API_USER_DEFAULT_VALID_DAYS,
            expiresAt: deriveApiUserExpiresAt({
              createdAt: now,
              validDays: Number.isFinite(validDays) && validDays >= 0 ? Math.floor(validDays) : API_USER_DEFAULT_VALID_DAYS,
            }),
            createdAt: now,
            notes: (remark ?? '').trim() || undefined,
          },
        ];

        await apiUsersApi.save(nextUsers);
        setCommandOutput(
            t('telegram_module.command_add_success', {
              defaultValue: '新增成功：{{name}}（{{key}}）已加入 API 用户并同步到 api-keys，模型限制：{{models}}。',
              name,
              key: apiKey,
              models: availableModels?.join(', ') || '未限制',
            })
        );
        return;
      }

      if (command === cmdLeftTime) {
        if (args.length < 1) {
          setCommandOutput(
            t('telegram_module.command_time_usage', {
              defaultValue: '参数不足。用法：{{command}} <name_or_api_key>',
              command: cmdLeftTime,
            })
          );
          return;
        }
        const query = args[0].trim();
        const normalizedQuery = query.toLowerCase();
        const users = await apiUsersApi.list();
        const user = users.find((item) => {
          const name = item.name.trim().toLowerCase();
          const remark = (item.remark ?? item.notes ?? '').trim().toLowerCase();
          const apiKey = item.apiKey.trim();
          return apiKey === query || name === normalizedQuery || remark === normalizedQuery;
        });
        if (!user) {
          setCommandOutput(
            t('telegram_module.command_user_not_found', {
              defaultValue: '未找到用户：{{query}}',
              query,
            })
          );
          return;
        }
        if (!user.expiresAt) {
          setCommandOutput(
            t('telegram_module.command_time_unset', {
              defaultValue: '用户 {{name}} 未设置过期时间。', name: user.name,
            })
          );
          return;
        }
        const expiresAtMs = Date.parse(user.expiresAt);
        if (!Number.isFinite(expiresAtMs)) {
          setCommandOutput(
            t('telegram_module.command_time_invalid', {
              defaultValue: '用户 {{name}} 的过期时间格式无效。', name: user.name,
            })
          );
          return;
        }
        const diff = expiresAtMs - Date.now();
        if (diff <= 0) {
          setCommandOutput(
            t('telegram_module.command_time_expired', {
              defaultValue: '用户 {{name}} 已过期（{{expiresAt}}）。',
              name: user.name,
              expiresAt: user.expiresAt,
            })
          );
          return;
        }
        const days = Math.floor(diff / DAY_MS);
        const hours = Math.floor((diff % DAY_MS) / (60 * 60 * 1000));
        setCommandOutput(
          t('telegram_module.command_time_result', {
            defaultValue: '用户 {{name}} 剩余时间：{{days}} 天 {{hours}} 小时（到期：{{expiresAt}}）。',
            name: user.name,
            days,
            hours,
            expiresAt: user.expiresAt,
          })
        );
        return;
      }

      if (command === cmdLeftUsage) {
        if (args.length < 1) {
          setCommandOutput(
            t('telegram_module.command_usage_usage', {
              defaultValue: '参数不足。用法：{{command}} <name_or_api_key>',
              command: cmdLeftUsage,
            })
          );
          return;
        }
        const query = args[0].trim();
        const normalizedQuery = query.toLowerCase();
        const users = await apiUsersApi.list();
        const user = users.find((item) => {
          const name = item.name.trim().toLowerCase();
          const remark = (item.remark ?? item.notes ?? '').trim().toLowerCase();
          const apiKey = item.apiKey.trim();
          return apiKey === query || name === normalizedQuery || remark === normalizedQuery;
        });
        if (!user) {
          setCommandOutput(
            t('telegram_module.command_user_not_found', {
              defaultValue: '未找到用户：{{query}}',
              query,
            })
          );
          return;
        }

        await loadUsageStats({ staleTimeMs: USAGE_STATS_STALE_TIME_MS });
        const latestUsageDetails = useUsageStatsStore.getState().usageDetails;
        const sourceIds = new Set(buildCandidateUsageSourceIds({ apiKey: user.apiKey }));
        const now = Date.now();
        const usage5h = countUsageBySource(latestUsageDetails, sourceIds, now - 5 * HOUR_MS);
        const usageWeekly = countUsageBySource(latestUsageDetails, sourceIds, now - 7 * DAY_MS);
        const usageTotal = countUsageBySource(latestUsageDetails, sourceIds);
        const used5h = getUsageMetricValue(user, usage5h.requests, usage5h.tokens);
        const usedWeekly = getUsageMetricValue(user, usageWeekly.requests, usageWeekly.tokens);
        const usedTotal = getUsageMetricValue(user, usageTotal.requests, usageTotal.tokens);

        const formatWindow = (label: string, used: number, limit?: number) => {
          if (!limit) {
            return `${label}：已用 ${used.toLocaleString()} / 未设置限额`;
          }
          const remaining = Math.max(limit - used, 0);
          return `${label}：已用 ${used.toLocaleString()}，剩余 ${remaining.toLocaleString()}`;
        };

        setCommandOutput(
          [
            t('telegram_module.command_usage_result_header', {
              defaultValue: '用户 {{name}}（按{{metric}}计）',
              name: user.name,
              metric: user.quotaMetric === 'tokens' ? 'Token' : '请求数',
            }),
            t('telegram_module.command_usage_total', {
              defaultValue: '总计已用：{{used}}',
              used: usedTotal.toLocaleString(),
            }),
            formatWindow('5h', used5h, user.limit5h),
            formatWindow('7d', usedWeekly, user.limitWeekly),
            formatWindow('总量', usedTotal, user.limitTotal),
          ].join('\\n')
        );
        return;
      }

      setCommandOutput(
        t('telegram_module.command_unknown', {
          defaultValue: '未知命令：{{command}}。支持命令：{{add}} / {{time}} / {{usage}}',
          command,
          add: cmdAdd,
          time: cmdLeftTime,
          usage: cmdLeftUsage,
        })
      );
    } catch (execError: unknown) {
      const message = execError instanceof Error ? execError.message : '';
      setCommandOutput(
        `${t('telegram_module.command_exec_failed', { defaultValue: '命令执行失败' })}${message ? `: ${message}` : ''}`
      );
    } finally {
      setExecuting(false);
    }
  };

  if (loading || !config) {
    return (
      <div className={styles.container}>
        <h1 className={styles.pageTitle}>{t('telegram_module.title', { defaultValue: 'TG 模块' })}</h1>
        <Card>
          <div className={styles.hint}>{t('common.loading', { defaultValue: '加载中...' })}</div>
        </Card>
      </div>
    );
  }

  return (
    <div className={styles.container}>
      <div className={styles.pageHeader}>
        <div>
          <h1 className={styles.pageTitle}>{t('telegram_module.title', { defaultValue: 'TG 模块' })}</h1>
          <p className={styles.description}>
            {t('telegram_module.subtitle', {
              defaultValue:
                '配置 Telegram Bot 与自动命令模板，用于新增 API 账号、查询账号剩余时间与剩余用量。',
            })}
          </p>
        </div>
        <div className={styles.actions}>
          <Button variant="secondary" onClick={handleDiscard} disabled={!dirty || saving}>
            {t('common.cancel', { defaultValue: '取消' })}
          </Button>
          <Button onClick={handleSave} loading={saving} disabled={!isConnected}>
            {t('common.save', { defaultValue: '保存' })}
          </Button>
        </div>
      </div>

      {error ? <div className={styles.errorBox}>{error}</div> : null}

      <Card title={t('telegram_module.basic', { defaultValue: '基础配置' })}>
        <div className={styles.formGrid}>
          <label className={styles.switchRow}>
            <span>{t('telegram_module.enabled', { defaultValue: '启用 TG 模块' })}</span>
            <input
              type="checkbox"
              checked={config.enabled}
              onChange={(event) => setConfig((prev) => (prev ? { ...prev, enabled: event.target.checked } : prev))}
              disabled={!isConnected || saving}
            />
          </label>

          <div className={styles.formRow}>
            <label>{t('telegram_module.bot_token', { defaultValue: 'Bot Token' })}</label>
            <input
              className="input"
              value={config.botToken ?? ''}
              onChange={(event) => setConfig((prev) => (prev ? { ...prev, botToken: event.target.value } : prev))}
              placeholder="123456:ABCDEF..."
              disabled={!isConnected || saving}
            />
          </div>

          <div className={styles.formRow}>
            <label>{t('telegram_module.webhook_url', { defaultValue: 'Webhook URL (可选)' })}</label>
            <input
              className="input"
              value={config.webhookUrl ?? ''}
              onChange={(event) => setConfig((prev) => (prev ? { ...prev, webhookUrl: event.target.value } : prev))}
              placeholder="https://your-host/tg/webhook"
              disabled={!isConnected || saving}
            />
          </div>

          <div className={styles.formRow}>
            <label>{t('telegram_module.chat_ids', { defaultValue: '允许的 Chat ID（逗号/换行分隔）' })}</label>
            <textarea
              className={styles.textarea}
              value={config.allowedChatIds.join('\n')}
              onChange={(event) =>
                setConfig((prev) =>
                  prev
                    ? {
                        ...prev,
                        allowedChatIds: parseChatIds(event.target.value),
                      }
                    : prev
                )
              }
              placeholder="12345678\n-1001234567890"
              disabled={!isConnected || saving}
            />
          </div>

          <div className={styles.formRow}>
            <label>{t('telegram_module.command_prefix', { defaultValue: '命令前缀' })}</label>
            <input
              className="input"
              value={config.commandPrefix}
              onChange={(event) =>
                setConfig((prev) =>
                  prev
                    ? {
                        ...prev,
                        commandPrefix: event.target.value,
                      }
                    : prev
                )
              }
              placeholder="/api"
              disabled={!isConnected || saving}
            />
          </div>
        </div>
      </Card>

      <Card title={t('telegram_module.templates', { defaultValue: '自动命令模板' })}>
        <div className={styles.templatesActions}>
          <Button
            size="sm"
            variant="secondary"
            onClick={() =>
              setConfig((prev) =>
                prev
                  ? {
                      ...prev,
                      templates: buildDefaultTemplates(),
                    }
                  : prev
              )
            }
            disabled={!isConnected || saving}
          >
            {t('telegram_module.reset_templates', { defaultValue: '恢复默认模板' })}
          </Button>
        </div>

        <div className={styles.formRow}>
          <label>{t('telegram_module.template_add', { defaultValue: '新增账号命令模板' })}</label>
          <input
            className="input"
            value={config.templates.addAccount}
            onChange={(event) =>
              setConfig((prev) =>
                prev
                  ? {
                      ...prev,
                      templates: { ...prev.templates, addAccount: event.target.value },
                    }
                  : prev
              )
            }
            disabled={!isConnected || saving}
          />
        </div>

        <div className={styles.formRow}>
          <label>{t('telegram_module.template_time', { defaultValue: '查询剩余时间命令模板' })}</label>
          <input
            className="input"
            value={config.templates.queryRemainingTime}
            onChange={(event) =>
              setConfig((prev) =>
                prev
                  ? {
                      ...prev,
                      templates: { ...prev.templates, queryRemainingTime: event.target.value },
                    }
                  : prev
              )
            }
            disabled={!isConnected || saving}
          />
        </div>

        <div className={styles.formRow}>
          <label>{t('telegram_module.template_usage', { defaultValue: '查询剩余用量命令模板' })}</label>
          <input
            className="input"
            value={config.templates.queryRemainingUsage}
            onChange={(event) =>
              setConfig((prev) =>
                prev
                  ? {
                      ...prev,
                      templates: { ...prev.templates, queryRemainingUsage: event.target.value },
                    }
                  : prev
              )
            }
            disabled={!isConnected || saving}
          />
        </div>

        <div className={styles.commandsGrid}>
          <div className={styles.commandCard}>
            <div className={styles.commandLabel}>{t('telegram_module.sample_add', { defaultValue: '新增账号示例' })}</div>
            <code className={styles.commandCode}>{commandSamples.add}</code>
            <Button size="sm" variant="secondary" onClick={() => copyText(commandSamples.add)}>
              {t('common.copy', { defaultValue: '复制' })}
            </Button>
          </div>

          <div className={styles.commandCard}>
            <div className={styles.commandLabel}>{t('telegram_module.sample_time', { defaultValue: '剩余时间示例' })}</div>
            <code className={styles.commandCode}>{commandSamples.time}</code>
            <Button size="sm" variant="secondary" onClick={() => copyText(commandSamples.time)}>
              {t('common.copy', { defaultValue: '复制' })}
            </Button>
          </div>

          <div className={styles.commandCard}>
            <div className={styles.commandLabel}>{t('telegram_module.sample_usage', { defaultValue: '剩余用量示例' })}</div>
            <code className={styles.commandCode}>{commandSamples.usage}</code>
            <Button size="sm" variant="secondary" onClick={() => copyText(commandSamples.usage)}>
              {t('common.copy', { defaultValue: '复制' })}
            </Button>
          </div>
        </div>
      </Card>

      <Card title={t('telegram_module.command_runner', { defaultValue: '自动命令执行器（调试）' })}>
        <div className={styles.formRow}>
          <label>
            {t('telegram_module.command_input', {
              defaultValue: '输入命令（支持 {{add}}、{{time}}、{{usage}}）',
              add: `${commandPrefix}_add`,
              time: `${commandPrefix}_left_time`,
              usage: `${commandPrefix}_left_usage`,
            })}
          </label>
          <input
            className="input"
            value={commandInput}
            onChange={(event) => setCommandInput(event.target.value)}
            placeholder={commandSamples.add}
            disabled={!isConnected || executing}
          />
        </div>

        <div className={styles.runnerActions}>
          <Button onClick={executeCommand} loading={executing} disabled={!isConnected}>
            {t('telegram_module.run_command', { defaultValue: '执行命令' })}
          </Button>
          <Button variant="secondary" onClick={() => setCommandOutput('')} disabled={!commandOutput}>
            {t('telegram_module.clear_output', { defaultValue: '清空输出' })}
          </Button>
        </div>

        <pre className={styles.outputBox}>
          {commandOutput ||
            t('telegram_module.output_placeholder', {
              defaultValue: '执行结果将显示在这里。',
            })}
        </pre>
      </Card>
    </div>
  );
}

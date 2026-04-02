import { Fragment, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { ToggleSwitch } from '@/components/ui/ToggleSwitch';
import { IconCheck, IconX } from '@/components/ui/icons';
import iconOpenaiLight from '@/assets/icons/openai-light.svg';
import iconOpenaiDark from '@/assets/icons/openai-dark.svg';
import type { OpenAIProviderConfig } from '@/types';
import { maskApiKey } from '@/utils/format';
import {
  buildCandidateUsageSourceIds,
  calculateStatusBarData,
  type KeyStats,
  type UsageDetail,
} from '@/utils/usage';
import styles from '@/pages/AiProvidersPage.module.scss';
import { ProviderList } from '../ProviderList';
import { ProviderStatusBar } from '../ProviderStatusBar';
import { getOpenAIProviderStats, getStatsBySource } from '../utils';
import { buildOpenAIProviderDisplayList } from './openaiProviderDisplayList';

interface OpenAISectionProps {
  configs: OpenAIProviderConfig[];
  keyStats: KeyStats;
  usageDetails: UsageDetail[];
  loading: boolean;
  disableControls: boolean;
  isSwitching: boolean;
  resolvedTheme: string;
  onAdd: () => void;
  onEdit: (index: number) => void;
  onDelete: (index: number) => void;
  onToggle: (index: number, enabled: boolean) => void;
}

export function OpenAISection({
  configs,
  keyStats,
  usageDetails,
  loading,
  disableControls,
  isSwitching,
  resolvedTheme,
  onAdd,
  onEdit,
  onDelete,
  onToggle,
}: OpenAISectionProps) {
  const { t } = useTranslation();
  const actionsDisabled = disableControls || loading || isSwitching;
  const toggleDisabled = disableControls || loading || isSwitching;

  const statusBarCache = useMemo(() => {
    const cache = new Map<string, ReturnType<typeof calculateStatusBarData>>();

    configs.forEach((provider) => {
      const sourceIds = new Set<string>();
      buildCandidateUsageSourceIds({ prefix: provider.prefix }).forEach((id) => sourceIds.add(id));
      (provider.apiKeyEntries || []).forEach((entry) => {
        buildCandidateUsageSourceIds({ apiKey: entry.apiKey }).forEach((id) => sourceIds.add(id));
      });

      const filteredDetails = sourceIds.size
        ? usageDetails.filter((detail) => sourceIds.has(detail.source))
        : [];
      cache.set(provider.name, calculateStatusBarData(filteredDetails));
    });

    return cache;
  }, [configs, usageDetails]);

  const displayConfigs = useMemo(() => buildOpenAIProviderDisplayList(configs), [configs]);

  return (
    <>
      <Card
        title={
          <span className={styles.cardTitle}>
            <img
              src={resolvedTheme === 'dark' ? iconOpenaiDark : iconOpenaiLight}
              alt=""
              className={styles.cardTitleIcon}
            />
            {t('ai_providers.openai_title')}
          </span>
        }
        extra={
          <Button size="sm" onClick={onAdd} disabled={actionsDisabled}>
            {t('ai_providers.openai_add_button')}
          </Button>
        }
      >
        <div className={styles.openaiProviderList}>
          <ProviderList<(typeof displayConfigs)[number]>
            items={displayConfigs}
            loading={loading}
            keyField={(entry) => `openai-provider-${entry.originalIndex}-${entry.item.name}`}
            emptyTitle={t('ai_providers.openai_empty_title')}
            emptyDescription={t('ai_providers.openai_empty_desc')}
            onEdit={(index) => onEdit(displayConfigs[index]!.originalIndex)}
            onDelete={(index) => onDelete(displayConfigs[index]!.originalIndex)}
            actionsDisabled={actionsDisabled}
            getRowDisabled={(entry) => entry.item.disabled === true}
            renderExtraActions={(entry) => (
              <ToggleSwitch
                label={t('ai_providers.config_toggle_label')}
                checked={!entry.item.disabled}
                disabled={toggleDisabled}
                onChange={(value) => void onToggle(entry.originalIndex, value)}
              />
            )}
            renderContent={(entry) => {
              const item = entry.item;
              const stats = getOpenAIProviderStats(item.apiKeyEntries, keyStats, item.prefix);
              const headerEntries = Object.entries(item.headers || {});
              const apiKeyEntries = item.apiKeyEntries || [];
              const statusData = statusBarCache.get(item.name) || calculateStatusBarData([]);
              const configDisabled = item.disabled === true;
              const modelCount = item.models?.length || 0;

              return (
                <Fragment>
                  <div className={styles.openaiSummaryHeader}>
                    <div className={styles.openaiSummaryTitleGroup}>
                      <div className="item-title">{item.name}</div>
                      <div className={styles.openaiSummaryMeta}>
                        <span
                          className={`${styles.openaiSummaryBadge} ${
                            configDisabled
                              ? styles.openaiSummaryBadgeDisabled
                              : styles.openaiSummaryBadgeEnabled
                          }`}
                        >
                          {configDisabled
                            ? t('ai_providers.config_disabled_badge')
                            : t('common.enabled', { defaultValue: 'Enabled' })}
                        </span>
                        {item.priority !== undefined && (
                          <span className={styles.openaiSummaryBadge}>
                            {t('common.priority')}: {item.priority}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                  <div className={styles.openaiBaseUrlRow}>
                    <span className={styles.fieldLabel}>{t('common.base_url')}:</span>
                    <span className={styles.fieldValue}>{item.baseUrl}</span>
                  </div>
                  <div className={styles.openaiSummaryBadges}>
                    <span className={styles.openaiSummaryBadge}>
                      {t('ai_providers.openai_keys_count')}: {apiKeyEntries.length}
                    </span>
                    <span className={styles.openaiSummaryBadge}>
                      {t('ai_providers.openai_models_count')}: {modelCount}
                    </span>
                    {item.prefix && (
                      <span className={styles.openaiSummaryBadge}>
                        {t('common.prefix')}: {item.prefix}
                      </span>
                    )}
                  </div>
                  {headerEntries.length > 0 && (
                    <div className={styles.headerBadgeList}>
                      {headerEntries.map(([key, value]) => (
                        <span key={key} className={styles.headerBadge}>
                          <strong>{key}:</strong> {value}
                        </span>
                      ))}
                    </div>
                  )}
                  {apiKeyEntries.length > 0 && (
                    <div className={styles.apiKeyEntriesSection}>
                      <div className={styles.apiKeyEntryList}>
                        {apiKeyEntries.map((apiKeyEntry, entryIndex) => {
                          const entryStats = getStatsBySource(apiKeyEntry.apiKey, keyStats);
                          return (
                            <div key={entryIndex} className={styles.apiKeyEntryCard}>
                              <span className={styles.apiKeyEntryIndex}>{entryIndex + 1}</span>
                              <span className={styles.apiKeyEntryKey}>
                                {maskApiKey(apiKeyEntry.apiKey)}
                              </span>
                              {apiKeyEntry.proxyUrl && (
                                <span className={styles.apiKeyEntryProxy}>{apiKeyEntry.proxyUrl}</span>
                              )}
                              <div className={styles.apiKeyEntryStats}>
                                <span
                                  className={`${styles.apiKeyEntryStat} ${styles.apiKeyEntryStatSuccess}`}
                                >
                                  <IconCheck size={12} /> {entryStats.success}
                                </span>
                                <span
                                  className={`${styles.apiKeyEntryStat} ${styles.apiKeyEntryStatFailure}`}
                                >
                                  <IconX size={12} /> {entryStats.failure}
                                </span>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                  {item.models?.length ? (
                    <div className={styles.modelTagList}>
                      {item.models.map((model) => (
                        <span key={model.name} className={styles.modelTag}>
                          <span className={styles.modelName}>{model.name}</span>
                          {model.alias && model.alias !== model.name && (
                            <span className={styles.modelAlias}>{model.alias}</span>
                          )}
                        </span>
                      ))}
                    </div>
                  ) : null}
                  {item.testModel && (
                    <div className={styles.fieldRow}>
                      <span className={styles.fieldLabel}>Test Model:</span>
                      <span className={styles.fieldValue}>{item.testModel}</span>
                    </div>
                  )}
                  <div className={styles.cardStats}>
                    <span className={`${styles.statPill} ${styles.statSuccess}`}>
                      {t('stats.success')}: {stats.success}
                    </span>
                    <span className={`${styles.statPill} ${styles.statFailure}`}>
                      {t('stats.failure')}: {stats.failure}
                    </span>
                  </div>
                  <ProviderStatusBar statusData={statusData} />
                </Fragment>
              );
            }}
          />
        </div>
      </Card>
    </>
  );
}

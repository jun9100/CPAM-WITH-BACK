const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

const clone = (value) => structuredClone(value);

export const normalizeUsageEventTimestampMs = (value) => {
  if (value instanceof Date) {
    const timestampMs = value.getTime();
    return Number.isFinite(timestampMs) ? timestampMs : 0;
  }

  const numeric = Number(value);
  if (Number.isFinite(numeric) && numeric > 0) {
    return Math.floor(numeric);
  }

  const parsed = Date.parse(String(value || ''));
  return Number.isFinite(parsed) ? parsed : 0;
};

const createEmptyUsageResponse = () => ({
  total_requests: 0,
  success_count: 0,
  failure_count: 0,
  total_tokens: 0,
  apis: {},
});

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

const recomputeUsageSummary = (payload) => {
  const usage = isPlainObject(payload) ? clone(payload) : createEmptyUsageResponse();
  const apis = isPlainObject(usage.apis) ? usage.apis : {};
  usage.apis = apis;

  let totalRequests = 0;
  let successCount = 0;
  let failureCount = 0;
  let totalTokens = 0;

  Object.values(apis).forEach((apiEntry) => {
    if (!isPlainObject(apiEntry)) return;
    const models = isPlainObject(apiEntry.models) ? apiEntry.models : {};
    let apiRequests = 0;
    let apiSuccess = 0;
    let apiFailure = 0;
    let apiTokens = 0;

    Object.values(models).forEach((modelEntry) => {
      if (!isPlainObject(modelEntry)) return;
      const modelRequests = Number(modelEntry.total_requests) || 0;
      const modelTokens = Number(modelEntry.total_tokens) || 0;
      const hasExplicitCounts =
        typeof modelEntry.success_count === 'number' || typeof modelEntry.failure_count === 'number';

      let modelSuccess = Number(modelEntry.success_count) || 0;
      let modelFailure = Number(modelEntry.failure_count) || 0;

      if (!hasExplicitCounts && Array.isArray(modelEntry.details)) {
        modelEntry.details.forEach((detail) => {
          if (detail?.failed === true) {
            modelFailure += 1;
          } else {
            modelSuccess += 1;
          }
        });
      }

      apiRequests += modelRequests;
      apiTokens += modelTokens;
      apiSuccess += modelSuccess;
      apiFailure += modelFailure;
    });

    apiEntry.total_requests = apiRequests;
    apiEntry.total_tokens = apiTokens;
    apiEntry.success_count = apiSuccess;
    apiEntry.failure_count = apiFailure;

    totalRequests += apiRequests;
    totalTokens += apiTokens;
    successCount += apiSuccess;
    failureCount += apiFailure;
  });

  usage.total_requests = totalRequests;
  usage.total_tokens = totalTokens;
  usage.success_count = successCount;
  usage.failure_count = failureCount;

  return usage;
};

const mergeUsagePayloads = (basePayload, overlayPayload) => {
  const merged = {
    ...createEmptyUsageResponse(),
    ...(isPlainObject(basePayload) ? clone(basePayload) : {}),
  };
  const mergedApis = isPlainObject(merged.apis) ? merged.apis : {};
  merged.apis = mergedApis;

  const overlayApis = isPlainObject(overlayPayload?.apis) ? overlayPayload.apis : {};
  Object.entries(overlayApis).forEach(([apiKey, overlayApiEntry]) => {
    const baseApiEntry = mergedApis[apiKey];
    const nextApiEntry = {
      ...(isPlainObject(baseApiEntry) ? baseApiEntry : {}),
      ...(isPlainObject(overlayApiEntry) ? overlayApiEntry : {}),
      models: {
        ...(
          isPlainObject(baseApiEntry?.models)
            ? baseApiEntry.models
            : {}
        ),
      },
    };
    const overlayModels = isPlainObject(overlayApiEntry?.models) ? overlayApiEntry.models : {};
    Object.entries(overlayModels).forEach(([modelName, overlayModelEntry]) => {
      const baseModelEntry = nextApiEntry.models[modelName];
      const baseDetails =
        isPlainObject(baseModelEntry) && Array.isArray(baseModelEntry.details)
          ? baseModelEntry.details
          : [];
      const overlayDetails =
        isPlainObject(overlayModelEntry) && Array.isArray(overlayModelEntry.details)
          ? overlayModelEntry.details
          : [];
      nextApiEntry.models[modelName] = {
        ...(isPlainObject(baseModelEntry) ? baseModelEntry : {}),
        ...(isPlainObject(overlayModelEntry) ? overlayModelEntry : {}),
        details: dedupeUsageDetails([...baseDetails, ...overlayDetails]),
      };
    });
    mergedApis[apiKey] = nextApiEntry;
  });

  return recomputeUsageSummary(merged);
};

const shouldPreferLocalUsage = (usageSources) => {
  const backendIndex = usageSources.indexOf('backend');
  const localIndexes = usageSources
    .map((source, index) => ({ source, index }))
    .filter((entry) => entry.source === 'db' || entry.source === 'runtime')
    .map((entry) => entry.index);
  const localIndex = localIndexes.length ? Math.min(...localIndexes) : -1;

  if (localIndex < 0) return false;
  if (backendIndex < 0) return true;
  return localIndex < backendIndex;
};

export const selectManagementUsagePayload = ({ backendPayload, localPayload, usageSources = [] }) => {
  const backendUsage = isPlainObject(backendPayload?.usage) ? backendPayload.usage : backendPayload;
  const localUsage = isPlainObject(localPayload?.usage) ? localPayload.usage : localPayload;

  if (!isPlainObject(backendUsage)) {
    return recomputeUsageSummary(localUsage);
  }
  if (!isPlainObject(localUsage)) {
    return recomputeUsageSummary(backendUsage);
  }

  const merged = mergeUsagePayloads(backendUsage, localUsage);
  if (!shouldPreferLocalUsage(usageSources)) {
    return merged;
  }

  const localApis = isPlainObject(localUsage.apis) ? localUsage.apis : {};
  Object.entries(localApis).forEach(([apiKey, apiEntry]) => {
    merged.apis[apiKey] = clone(apiEntry);
  });

  return recomputeUsageSummary(merged);
};

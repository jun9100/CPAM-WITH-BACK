import { API_USER_DEFAULT_VALID_DAYS } from './constants.ts';

const DAY_MS = 24 * 60 * 60 * 1000;

const normalizeIsoDateTime = (value: unknown): string | undefined => {
  const text = String(value ?? '').trim();
  if (!text) return undefined;
  const parsed = Date.parse(text);
  if (!Number.isFinite(parsed)) return undefined;
  return new Date(parsed).toISOString();
};

export const normalizeApiUserValidDays = (value: unknown): number | undefined => {
  const num = Number(value);
  if (!Number.isFinite(num)) return undefined;
  if (num < 0) return undefined;
  return Math.round(num * 1000) / 1000;
};

export const resolveApiUserValidDays = (input: {
  createdAt?: string;
  validDays?: unknown;
  expiresAt?: unknown;
}): number | undefined => {
  const createdAt = normalizeIsoDateTime(input.createdAt);
  const expiresAt = normalizeIsoDateTime(input.expiresAt);
  if (createdAt && expiresAt) {
    const createdMs = Date.parse(createdAt);
    const expiresAtMs = Date.parse(expiresAt);
    if (Number.isFinite(createdMs) && Number.isFinite(expiresAtMs) && expiresAtMs > createdMs) {
      return Math.round(((expiresAtMs - createdMs) / DAY_MS) * 1000) / 1000;
    }
  }
  return normalizeApiUserValidDays(input.validDays);
};

export const deriveApiUserExpiresAt = (input: {
  createdAt?: string;
  validDays?: number;
  expiresAt?: string;
}): string | undefined => {
  const normalizedExpiresAt = normalizeIsoDateTime(input.expiresAt);
  if (normalizedExpiresAt) return normalizedExpiresAt;

  const createdAt = normalizeIsoDateTime(input.createdAt);
  const validDays = normalizeApiUserValidDays(input.validDays);
  if (!createdAt || validDays === undefined || validDays <= 0) return undefined;

  const createdMs = Date.parse(createdAt);
  if (!Number.isFinite(createdMs)) return undefined;
  return new Date(createdMs + validDays * DAY_MS).toISOString();
};

export const createDefaultApiUserLifecycleFields = (createdAt = new Date().toISOString()) => ({
  validDays: API_USER_DEFAULT_VALID_DAYS,
  expiresAt: deriveApiUserExpiresAt({
    createdAt,
    validDays: API_USER_DEFAULT_VALID_DAYS,
  }),
});

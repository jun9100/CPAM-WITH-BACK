const hasAuthorizationHeaderValue = (value: unknown): boolean => {
  if (!value) return false;
  if (Array.isArray(value)) {
    return value.some((item) => String(item ?? '').trim().length > 0);
  }
  return String(value).trim().length > 0;
};

export const requestHasAuthorizationHeader = (headers: unknown): boolean => {
  if (!headers || typeof headers !== 'object') {
    return false;
  }

  const headerRecord = headers as {
    Authorization?: unknown;
    authorization?: unknown;
    AUTHORIZATION?: unknown;
    get?: (name: string) => unknown;
  };

  const directHeader =
    headerRecord.Authorization ??
    headerRecord.authorization ??
    headerRecord.AUTHORIZATION;

  if (hasAuthorizationHeaderValue(directHeader)) {
    return true;
  }

  if (typeof headerRecord.get === 'function') {
    return hasAuthorizationHeaderValue(headerRecord.get('Authorization'));
  }

  return false;
};

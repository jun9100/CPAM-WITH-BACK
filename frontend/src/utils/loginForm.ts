export interface LoginFormAuthSnapshot {
  apiBase: string;
  managementKey: string;
  rememberPassword: boolean;
}

export interface ResolveLoginFormStateOptions {
  detectedBase: string;
  authSnapshot: LoginFormAuthSnapshot;
}

export interface LoginFormState {
  apiBase: string;
  managementKey: string;
  rememberPassword: boolean;
}

export const resolveLoginFormState = ({
  detectedBase,
  authSnapshot
}: ResolveLoginFormStateOptions): LoginFormState => ({
  apiBase: authSnapshot.apiBase || detectedBase,
  managementKey: authSnapshot.managementKey || '',
  rememberPassword: authSnapshot.rememberPassword || Boolean(authSnapshot.managementKey)
});

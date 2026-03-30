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

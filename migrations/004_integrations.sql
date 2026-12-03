-- Stage 7: reusable MCP application connections
-- Catalog rows are synced from src/integrations/catalog.js at startup.

CREATE TABLE IF NOT EXISTS integrations (
  key TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  transport TEXT NOT NULL DEFAULT 'streamable-http',
  server_url TEXT NOT NULL,
  auth_type TEXT NOT NULL CHECK (auth_type IN ('api_key', 'oauth', 'system_api_key')),
  scope TEXT NOT NULL DEFAULT 'user' CHECK (scope IN ('user', 'system')),
  enabled INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0,
  scopes_json TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS user_integrations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  integration_key TEXT NOT NULL REFERENCES integrations(key) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'connected'
    CHECK (status IN ('connected', 'needs_reauth', 'error', 'disabled')),
  account_label TEXT,
  credentials_encrypted TEXT,
  credentials_iv TEXT,
  credentials_tag TEXT,
  token_expires_at TEXT,
  scopes TEXT,
  metadata_json TEXT,
  last_error TEXT,
  connected_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (user_id, integration_key)
);

CREATE TABLE IF NOT EXISTS oauth_states (
  state TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  integration_key TEXT NOT NULL REFERENCES integrations(key) ON DELETE CASCADE,
  code_verifier_encrypted TEXT,
  code_verifier_iv TEXT,
  code_verifier_tag TEXT,
  client_secret_encrypted TEXT,
  client_secret_iv TEXT,
  client_secret_tag TEXT,
  token_endpoint TEXT,
  authorization_endpoint TEXT,
  redirect_uri TEXT,
  resource TEXT,
  client_id TEXT,
  scope TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL,
  used_at TEXT
);

CREATE TABLE IF NOT EXISTS connect_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token_hash TEXT NOT NULL UNIQUE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL DEFAULT 'connect',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL,
  used_at TEXT
);

CREATE TABLE IF NOT EXISTS mcp_tool_cache (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  integration_key TEXT NOT NULL REFERENCES integrations(key) ON DELETE CASCADE,
  remote_name TEXT NOT NULL,
  namespaced_name TEXT NOT NULL,
  description TEXT,
  input_schema_json TEXT,
  annotations_json TEXT,
  fetched_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS integration_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER,
  integration_key TEXT,
  action TEXT NOT NULL,
  detail TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_user_integrations_user ON user_integrations(user_id);
CREATE INDEX IF NOT EXISTS idx_user_integrations_key ON user_integrations(integration_key);
CREATE INDEX IF NOT EXISTS idx_oauth_states_expiry ON oauth_states(expires_at);
CREATE INDEX IF NOT EXISTS idx_connect_tokens_hash ON connect_tokens(token_hash);
CREATE INDEX IF NOT EXISTS idx_connect_tokens_expiry ON connect_tokens(expires_at);
CREATE INDEX IF NOT EXISTS idx_mcp_tool_cache_lookup ON mcp_tool_cache(user_id, integration_key);
CREATE INDEX IF NOT EXISTS idx_mcp_tool_cache_name ON mcp_tool_cache(namespaced_name);
CREATE UNIQUE INDEX IF NOT EXISTS idx_mcp_tool_cache_unique
  ON mcp_tool_cache(COALESCE(user_id, 0), integration_key, remote_name);
CREATE INDEX IF NOT EXISTS idx_integration_audit_user ON integration_audit(user_id, created_at);

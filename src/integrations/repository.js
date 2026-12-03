import { getDb } from '../memory/db.js';
import { decryptJson, encryptJson } from './crypto.js';

function parseJson(value, fallback = null) {
  if (!value) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function nowIso() {
  return new Date().toISOString();
}

export function syncCatalog(entries) {
  const db = getDb();
  const upsert = db.prepare(
    `INSERT INTO integrations
       (key, name, description, transport, server_url, auth_type, scope, enabled,
        sort_order, scopes_json, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET
       name = excluded.name,
       description = excluded.description,
       transport = excluded.transport,
       server_url = excluded.server_url,
       auth_type = excluded.auth_type,
       scope = excluded.scope,
       enabled = excluded.enabled,
       sort_order = excluded.sort_order,
       scopes_json = excluded.scopes_json,
       updated_at = datetime('now')`
  );

  const disabled = db.prepare(
    `UPDATE integrations SET enabled = 0, updated_at = datetime('now') WHERE key = ?`
  );

  db.transaction(() => {
    for (const entry of entries) {
      upsert.run(
        entry.key,
        entry.name,
        entry.description ?? null,
        entry.transport ?? 'streamable-http',
        entry.serverUrl,
        entry.authType,
        entry.scope ?? 'user',
        entry.enabled === false ? 0 : 1,
        Number(entry.sortOrder) || 0,
        entry.scopes?.length ? JSON.stringify(entry.scopes) : null
      );
    }
    const keys = new Set(entries.map((entry) => entry.key));
    const existing = db.prepare('SELECT key FROM integrations').all();
    for (const row of existing) {
      if (!keys.has(row.key)) disabled.run(row.key);
    }
  })();
}

export function listCatalog() {
  return getDb()
    .prepare(
      `SELECT * FROM integrations
       WHERE enabled = 1
       ORDER BY sort_order ASC, name ASC`
    )
    .all()
    .map((row) => ({ ...row, scopes: parseJson(row.scopes_json, []) }));
}

export function getCatalogRow(key) {
  const row = getDb().prepare('SELECT * FROM integrations WHERE key = ?').get(key);
  if (!row) return null;
  return { ...row, scopes: parseJson(row.scopes_json, []) };
}

export function listUserIntegrations(userId) {
  return getDb()
    .prepare(
      `SELECT ui.*, i.name, i.description, i.auth_type, i.scope, i.enabled
       FROM user_integrations ui
       JOIN integrations i ON i.key = ui.integration_key
       WHERE ui.user_id = ?
       ORDER BY i.sort_order ASC, i.name ASC`
    )
    .all(userId);
}

export function getUserIntegration(userId, integrationKey) {
  const row = getDb()
    .prepare(
      `SELECT ui.*, i.name, i.description, i.auth_type, i.scope, i.enabled
       FROM user_integrations ui
       JOIN integrations i ON i.key = ui.integration_key
       WHERE ui.user_id = ? AND ui.integration_key = ?`
    )
    .get(userId, integrationKey);
  return row ?? null;
}

export function upsertUserIntegration({
  userId,
  integrationKey,
  status = 'connected',
  accountLabel = null,
  credentials = null,
  tokenExpiresAt = null,
  scopes = null,
  metadata = null,
  lastError = null,
}) {
  const db = getDb();
  const existing = getUserIntegration(userId, integrationKey);
  const encrypted = credentials ? encryptJson(credentials) : null;

  if (existing) {
    db.prepare(
      `UPDATE user_integrations
       SET status = ?,
           account_label = COALESCE(?, account_label),
           credentials_encrypted = COALESCE(?, credentials_encrypted),
           credentials_iv = COALESCE(?, credentials_iv),
           credentials_tag = COALESCE(?, credentials_tag),
           token_expires_at = COALESCE(?, token_expires_at),
           scopes = COALESCE(?, scopes),
           metadata_json = COALESCE(?, metadata_json),
           last_error = ?,
           updated_at = datetime('now')
       WHERE user_id = ? AND integration_key = ?`
    ).run(
      status,
      accountLabel,
      encrypted?.ciphertext ?? null,
      encrypted?.iv ?? null,
      encrypted?.tag ?? null,
      tokenExpiresAt,
      scopes ? JSON.stringify(scopes) : null,
      metadata ? JSON.stringify(metadata) : null,
      lastError,
      userId,
      integrationKey
    );
  } else {
    db.prepare(
      `INSERT INTO user_integrations
         (user_id, integration_key, status, account_label,
          credentials_encrypted, credentials_iv, credentials_tag,
          token_expires_at, scopes, metadata_json, last_error)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      userId,
      integrationKey,
      status,
      accountLabel,
      encrypted?.ciphertext ?? null,
      encrypted?.iv ?? null,
      encrypted?.tag ?? null,
      tokenExpiresAt,
      scopes ? JSON.stringify(scopes) : null,
      metadata ? JSON.stringify(metadata) : null,
      lastError
    );
  }

  return getUserIntegration(userId, integrationKey);
}

export function updateUserIntegrationStatus({
  userId,
  integrationKey,
  status,
  lastError = null,
  tokenExpiresAt,
}) {
  getDb()
    .prepare(
      `UPDATE user_integrations
       SET status = ?, last_error = ?,
           token_expires_at = COALESCE(?, token_expires_at),
           updated_at = datetime('now')
       WHERE user_id = ? AND integration_key = ?`
    )
    .run(status, lastError, tokenExpiresAt ?? null, userId, integrationKey);
  return getUserIntegration(userId, integrationKey);
}

export function deleteUserIntegration(userId, integrationKey) {
  const db = getDb();
  db.transaction(() => {
    db.prepare(
      'DELETE FROM mcp_tool_cache WHERE user_id = ? AND integration_key = ?'
    ).run(userId, integrationKey);
    db.prepare(
      'DELETE FROM user_integrations WHERE user_id = ? AND integration_key = ?'
    ).run(userId, integrationKey);
  })();
}

export function decryptedCredentials(row) {
  if (!row?.credentials_encrypted) return null;
  try {
    return decryptJson({
      ciphertext: row.credentials_encrypted,
      iv: row.credentials_iv,
      tag: row.credentials_tag,
    });
  } catch {
    return null;
  }
}

export function listConnectedIntegrations(userId) {
  return getDb()
    .prepare(
      `SELECT ui.*, i.name, i.auth_type, i.scope, i.server_url
       FROM user_integrations ui
       JOIN integrations i ON i.key = ui.integration_key
       WHERE ui.user_id = ? AND ui.status = 'connected' AND i.enabled = 1
       ORDER BY i.sort_order ASC`
    )
    .all(userId);
}

export function createConnectTokenRecord({ userId, tokenHash, expiresAt, purpose = 'connect' }) {
  const info = getDb()
    .prepare(
      `INSERT INTO connect_tokens (token_hash, user_id, purpose, expires_at)
       VALUES (?, ?, ?, ?)`
    )
    .run(tokenHash, userId, purpose, expiresAt);
  return Number(info.lastInsertRowid);
}

export function consumeConnectToken(tokenHash) {
  const db = getDb();
  return db.transaction(() => {
    const row = db.prepare('SELECT * FROM connect_tokens WHERE token_hash = ?').get(tokenHash);
    if (!row || row.used_at) return null;
    if (new Date(row.expires_at).getTime() <= Date.now()) return null;
    const changed = db
      .prepare('UPDATE connect_tokens SET used_at = ? WHERE id = ? AND used_at IS NULL')
      .run(nowIso(), row.id).changes;
    return changed > 0 ? row : null;
  })();
}

export function cleanupExpiredConnectTokens() {
  return getDb()
    .prepare(
      `DELETE FROM connect_tokens
       WHERE expires_at <= ? OR used_at IS NOT NULL AND used_at <= ?`
    )
    .run(nowIso(), new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()).changes;
}

export function createOAuthStateRecord({
  state,
  userId,
  integrationKey,
  codeVerifier = null,
  clientSecret = null,
  redirectUri = null,
  resource = null,
  clientId = null,
  tokenEndpoint = null,
  authorizationEndpoint = null,
  scope = null,
  expiresAt,
}) {
  const verifier = codeVerifier ? encryptJson({ verifier: codeVerifier }) : null;
  const secret = clientSecret ? encryptJson({ secret: clientSecret }) : null;
  getDb()
    .prepare(
      `INSERT INTO oauth_states
         (state, user_id, integration_key, code_verifier_encrypted, code_verifier_iv,
          code_verifier_tag, client_secret_encrypted, client_secret_iv, client_secret_tag,
          token_endpoint, authorization_endpoint, redirect_uri, resource, client_id, scope,
          expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      state,
      userId,
      integrationKey,
      verifier?.ciphertext ?? null,
      verifier?.iv ?? null,
      verifier?.tag ?? null,
      secret?.ciphertext ?? null,
      secret?.iv ?? null,
      secret?.tag ?? null,
      tokenEndpoint,
      authorizationEndpoint,
      redirectUri,
      resource,
      clientId,
      scope,
      expiresAt
    );
}

export function consumeOAuthState(state) {
  const db = getDb();
  return db.transaction(() => {
    const row = db.prepare('SELECT * FROM oauth_states WHERE state = ?').get(state);
    if (!row || row.used_at) return null;
    if (new Date(row.expires_at).getTime() <= Date.now()) return null;
    const changed = db
      .prepare('UPDATE oauth_states SET used_at = ? WHERE state = ? AND used_at IS NULL')
      .run(nowIso(), state).changes;
    if (changed === 0) return null;

    let codeVerifier = null;
    if (row.code_verifier_encrypted) {
      try {
        codeVerifier = decryptJson({
          ciphertext: row.code_verifier_encrypted,
          iv: row.code_verifier_iv,
          tag: row.code_verifier_tag,
        })?.verifier;
      } catch {
        codeVerifier = null;
      }
    }

    let clientSecret = null;
    if (row.client_secret_encrypted) {
      try {
        clientSecret = decryptJson({
          ciphertext: row.client_secret_encrypted,
          iv: row.client_secret_iv,
          tag: row.client_secret_tag,
        })?.secret;
      } catch {
        clientSecret = null;
      }
    }

    return { ...row, codeVerifier, clientSecret };
  })();
}

export function cleanupExpiredOAuthStates() {
  return getDb()
    .prepare('DELETE FROM oauth_states WHERE expires_at <= ?')
    .run(nowIso()).changes;
}

export function replaceToolCache({ userId = null, integrationKey, tools }) {
  const db = getDb();
  const fetchedAt = nowIso();
  const insert = db.prepare(
    `INSERT OR REPLACE INTO mcp_tool_cache
       (user_id, integration_key, remote_name, namespaced_name, description,
        input_schema_json, annotations_json, fetched_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  );

  db.transaction(() => {
    if (userId == null) {
      db.prepare('DELETE FROM mcp_tool_cache WHERE user_id IS NULL AND integration_key = ?').run(
        integrationKey
      );
    } else {
      db.prepare('DELETE FROM mcp_tool_cache WHERE user_id = ? AND integration_key = ?').run(
        userId,
        integrationKey
      );
    }

    for (const tool of tools) {
      insert.run(
        userId,
        integrationKey,
        tool.remoteName,
        tool.namespacedName,
        tool.description ?? null,
        JSON.stringify(tool.inputSchema ?? { type: 'object', properties: {} }),
        tool.annotations ? JSON.stringify(tool.annotations) : null,
        fetchedAt
      );
    }
  })();

  return tools.length;
}

export function getToolCache({ userId = null, integrationKey }) {
  const rows =
    userId == null
      ? getDb()
          .prepare(
            `SELECT * FROM mcp_tool_cache
             WHERE user_id IS NULL AND integration_key = ?
             ORDER BY remote_name ASC`
          )
          .all(integrationKey)
      : getDb()
          .prepare(
            `SELECT * FROM mcp_tool_cache
             WHERE user_id = ? AND integration_key = ?
             ORDER BY remote_name ASC`
          )
          .all(userId, integrationKey);

  return rows.map((row) => ({
    ...row,
    inputSchema: parseJson(row.input_schema_json, { type: 'object', properties: {} }),
    annotations: parseJson(row.annotations_json, null),
  }));
}

export function listAllToolCacheForUser(userId) {
  return getDb()
    .prepare(
      `SELECT c.*, i.name, i.auth_type, i.scope, i.enabled
       FROM mcp_tool_cache c
       JOIN integrations i ON i.key = c.integration_key
       WHERE (c.user_id = ? OR c.user_id IS NULL)
         AND i.enabled = 1
       ORDER BY i.sort_order ASC, c.remote_name ASC`
    )
    .all(userId)
    .map((row) => ({
      ...row,
      inputSchema: parseJson(row.input_schema_json, { type: 'object', properties: {} }),
      annotations: parseJson(row.annotations_json, null),
    }));
}

export function clearToolCache({ userId = null, integrationKey }) {
  if (userId == null) {
    return getDb()
      .prepare('DELETE FROM mcp_tool_cache WHERE user_id IS NULL AND integration_key = ?')
      .run(integrationKey).changes;
  }
  return getDb()
    .prepare('DELETE FROM mcp_tool_cache WHERE user_id = ? AND integration_key = ?')
    .run(userId, integrationKey).changes;
}

export function isCacheFresh(rows, ttlSeconds) {
  if (!rows.length) return false;
  const fetchedAt = new Date(rows[0].fetched_at).getTime();
  return Number.isFinite(fetchedAt) && Date.now() - fetchedAt < ttlSeconds * 1000;
}

export function recordAudit({ userId = null, integrationKey = null, action, detail = null }) {
  getDb()
    .prepare(
      `INSERT INTO integration_audit (user_id, integration_key, action, detail)
       VALUES (?, ?, ?, ?)`
    )
    .run(userId, integrationKey, action, detail ? JSON.stringify(detail) : null);
}

export function listAudit({ userId, limit = 20 }) {
  return getDb()
    .prepare(
      `SELECT * FROM integration_audit
       WHERE user_id = ?
       ORDER BY id DESC LIMIT ?`
    )
    .all(userId, Math.min(Math.max(Number(limit) || 20, 1), 100));
}

import { config } from '../config/index.js';
import { getUserById } from '../memory/repositories/users.js';
import { logger } from '../utils/logger.js';
import { callMcpTool, listMcpTools } from '../mcp/client.js';
import { convertMcpTool, filterMcpTools, toolLooksLikeWrite } from '../mcp/schema.js';
import {
  INTEGRATION_CATALOG,
  getCatalogEntry,
} from './catalog.js';
import { createConnectToken, hashToken, verifyConnectToken } from './crypto.js';
import {
  buildOAuthStart,
  credentialsNeedRefresh,
  exchangeOAuthCode,
  refreshOAuthCredentials,
} from './oauth.js';
import {
  cleanupExpiredConnectTokens,
  cleanupExpiredOAuthStates,
  clearToolCache,
  consumeConnectToken,
  consumeOAuthState,
  createConnectTokenRecord,
  createOAuthStateRecord,
  decryptedCredentials,
  deleteUserIntegration,
  getToolCache,
  getUserIntegration,
  isCacheFresh,
  listAllToolCacheForUser,
  listCatalog,
  listConnectedIntegrations,
  listUserIntegrations,
  recordAudit,
  replaceToolCache,
  syncCatalog,
  updateUserIntegrationStatus,
  upsertUserIntegration,
} from './repository.js';

let catalogSynced = false;

export function normalizeWaId(value) {
  return String(value ?? '').replace(/[^\d]/g, '');
}

export function ensureCatalogSynced() {
  if (catalogSynced) return;
  syncCatalog(INTEGRATION_CATALOG);
  catalogSynced = true;
}

export function isAdminUser(waId) {
  const normalized = normalizeWaId(waId);
  if (!normalized || config.integrations.adminWaIds.length === 0) return false;
  return config.integrations.adminWaIds.includes(normalized);
}

function resolveWaId({ userId, waId }) {
  if (waId) return normalizeWaId(waId);
  if (!userId) return '';
  return normalizeWaId(getUserById(userId)?.wa_id);
}

function isSystemConfigured(entry) {
  if (entry.provider === 'kapso') {
    return Boolean(config.integrations.kapso.enabled && config.kapso.apiKey);
  }
  return false;
}

function oauthIsConfigured(entry) {
  if (entry.authType !== 'oauth') return false;
  if (entry.provider === 'google') {
    return Boolean(
      config.integrations.google.clientId && config.integrations.google.clientSecret
    );
  }
  if (entry.provider === 'notion') return true;
  return false;
}

function isAdminEntry(entry) {
  return entry.adminOnly === true || entry.scope === 'system';
}

function cacheUserId(entry, userId) {
  return entry.scope === 'system' ? null : userId;
}

function mergeHeaders(entry, authorization) {
  return {
    ...(entry.headers ?? {}),
    authorization,
  };
}

function isUnauthorized(error) {
  return error?.code === 'unauthorized' || Number(error?.status) === 401;
}

function isReauthError(error) {
  return error?.code === 'reauth_required' || error?.code === 'oauth_failed';
}

async function markNeedsReauth(entry, userId, error) {
  if (entry.scope !== 'user') return;
  try {
    updateUserIntegrationStatus({
      userId,
      integrationKey: entry.key,
      status: 'needs_reauth',
      lastError: String(error?.message ?? 'Authorization expired').slice(0, 500),
    });
    clearToolCache({ userId, integrationKey: entry.key });
  } catch (updateError) {
    logger.warn('Could not mark integration for reauthorization', {
      integration: entry.key,
      message: updateError.message,
    });
  }
}

async function resolveAuth(entry, { userId, waId }) {
  if (entry.scope === 'system') {
    if (!isAdminUser(resolveWaId({ userId, waId }))) {
      throw new Error('This integration is restricted to the admin account');
    }
    if (!isSystemConfigured(entry)) {
      throw new Error('This system integration is not configured');
    }
    return {
      headers: mergeHeaders(entry, `Bearer ${config.kapso.apiKey}`),
      accountLabel: 'Project-wide (admin)',
      row: null,
      credentials: null,
    };
  }

  const row = getUserIntegration(userId, entry.key);
  if (!row || row.status !== 'connected') {
    throw new Error(`${entry.name} is not connected`);
  }

  let credentials = decryptedCredentials(row);
  if (!credentials) {
    await markNeedsReauth(entry, userId, new Error('Stored credentials could not be read'));
    throw new Error(`${entry.name} needs to be reconnected`);
  }

  if (entry.authType === 'oauth' && credentialsNeedRefresh(credentials)) {
    try {
      credentials = await refreshOAuthCredentials(entry, credentials);
      upsertUserIntegration({
        userId,
        integrationKey: entry.key,
        status: 'connected',
        credentials,
        tokenExpiresAt: credentials.expiresAt,
        scopes: credentials.scope ? String(credentials.scope).split(' ') : entry.scopes,
      });
    } catch (error) {
      if (error.code === 'reauth_required') {
        await markNeedsReauth(entry, userId, error);
        throw new Error(`${entry.name} needs to be reconnected`);
      }
      logger.warn('OAuth token refresh failed temporarily', {
        integration: entry.key,
        message: error.message,
      });
      throw new Error(`${entry.name} is temporarily unavailable`);
    }
  }

  const token = credentials.token || credentials.accessToken;
  if (!token) {
    await markNeedsReauth(entry, userId, new Error('No access token is stored'));
    throw new Error(`${entry.name} needs to be reconnected`);
  }

  return {
    headers: mergeHeaders(entry, `Bearer ${token}`),
    accountLabel: row.account_label,
    row,
    credentials,
  };
}

export function listAvailableIntegrations({ userId, waId }) {
  if (!config.integrations.enabled) return [];
  ensureCatalogSynced();

  const admin = isAdminUser(resolveWaId({ userId, waId }));
  const userRows = new Map(
    listUserIntegrations(userId).map((row) => [row.integration_key, row])
  );

  return listCatalog()
    .map((row) => {
      const entry = getCatalogEntry(row.key);
      if (!entry) return null;

      const restricted = isAdminEntry(entry);
      if (restricted && !admin) {
        return null;
      }

      const userRow = userRows.get(entry.key) ?? null;
      const system = entry.scope === 'system';
      const configured = system ? isSystemConfigured(entry) : true;
      const status = system
        ? configured
          ? 'connected'
          : 'not_configured'
        : userRow?.status ?? 'not_connected';

      return {
        key: entry.key,
        name: entry.name,
        description: entry.description,
        authType: entry.authType,
        scope: entry.scope,
        adminOnly: Boolean(entry.adminOnly),
        system,
        hidden: false,
        status,
        connected:
          status === 'connected' ||
          (system && configured),
        canConnect: !system && configured && (entry.authType === 'api_key' || oauthIsConfigured(entry)),
        oauthReady: oauthIsConfigured(entry),
        configured,
        accountLabel: userRow?.account_label ?? (system ? 'Project-wide (admin)' : null),
        connectedAt: userRow?.connected_at ?? null,
        lastError: userRow?.last_error ?? null,
        credentialLabel: entry.credentialLabel ?? null,
        credentialHelp: entry.credentialHelp ?? null,
        docsUrl: entry.docsUrl ?? null,
        sortOrder: entry.sortOrder ?? 0,
      };
    })
    .filter(Boolean)
    .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
}

export function getConnectionSummary({ userId, waId }) {
  if (!config.integrations.enabled) return [];
  ensureCatalogSynced();
  const admin = isAdminUser(resolveWaId({ userId, waId }));
  const entries = listConnectedIntegrations(userId).map((row) => ({
    key: row.integration_key,
    name: row.name,
    scope: row.scope,
    accountLabel: row.account_label,
  }));

  for (const entry of INTEGRATION_CATALOG) {
    if (entry.scope !== 'system') continue;
    if (!admin || !isSystemConfigured(entry)) continue;
    entries.push({
      key: entry.key,
      name: entry.name,
      scope: 'system',
      accountLabel: 'Project-wide (admin)',
    });
  }

  return entries;
}

export async function refreshToolCache({ entry, userId, waId, allowWrite = true }) {
  const auth = await resolveAuth(entry, { userId, waId });
  const rawTools = await listMcpTools({
    serverUrl: entry.serverUrl,
    headers: auth.headers,
  });

  const allowlist =
    entry.provider === 'kapso' && config.integrations.kapso.allowlist.length > 0
      ? config.integrations.kapso.allowlist
      : entry.toolAllowlist ?? null;
  const writeAllowed =
    entry.provider === 'kapso' ? config.integrations.kapso.allowWrite : allowWrite;

  const filtered = filterMcpTools(entry, rawTools, {
    allowlist,
    denylist: entry.toolDenylist ?? null,
    allowWrite: writeAllowed,
    limit: config.integrations.maxToolsPerIntegration,
  });
  const converted = filtered.map((tool) => convertMcpTool(entry, tool));

  replaceToolCache({
    userId: cacheUserId(entry, userId),
    integrationKey: entry.key,
    tools: converted,
  });

  logger.info('MCP tool cache refreshed', {
    integration: entry.key,
    discovered: rawTools.length,
    exposed: converted.length,
  });

  return converted;
}

async function ensureCachedTools(entry, { userId, waId }) {
  const cacheUserIdValue = cacheUserId(entry, userId);
  const cached = getToolCache({ userId: cacheUserIdValue, integrationKey: entry.key });

  if (cached.length > 0) {
    if (!isCacheFresh(cached, config.integrations.toolCacheTtlSeconds)) {
      void refreshToolCache({ entry, userId, waId }).catch((error) => {
        logger.warn('Background MCP tool refresh failed', {
          integration: entry.key,
          message: error.message,
        });
      });
    }
    return cached;
  }

  try {
    await refreshToolCache({ entry, userId, waId });
    return getToolCache({ userId: cacheUserIdValue, integrationKey: entry.key });
  } catch (error) {
    logger.warn('MCP tool discovery failed', {
      integration: entry.key,
      message: error.message,
    });
    return [];
  }
}

export async function getMcpToolsForUser({ userId, waId }) {
  if (!config.integrations.enabled) return [];
  ensureCatalogSynced();

  const admin = isAdminUser(resolveWaId({ userId, waId }));
  const entries = listConnectedIntegrations(userId)
    .map((row) => getCatalogEntry(row.integration_key))
    .filter(Boolean);

  if (admin) {
    for (const entry of INTEGRATION_CATALOG) {
      if (entry.scope === 'system' && isSystemConfigured(entry)) entries.push(entry);
    }
  }

  const seen = new Set();
  const uniqueEntries = entries.filter((entry) => {
    if (seen.has(entry.key)) return false;
    seen.add(entry.key);
    return true;
  });

  const groups = await Promise.all(
    uniqueEntries.map(async (entry) => {
      const rows = await ensureCachedTools(entry, { userId, waId });
      return rows.map((row) => ({
        ...row,
        integrationName: entry.name,
        isWrite: toolLooksLikeWrite({
          name: row.remote_name,
          annotations: row.annotations,
        }),
      }));
    })
  );

  return groups.flat();
}

export async function findMcpToolForUser({ userId, waId, namespacedName }) {
  if (!config.integrations.enabled) return null;
  ensureCatalogSynced();

  const row = listAllToolCacheForUser(userId).find(
    (candidate) => candidate.namespaced_name === namespacedName
  );
  if (!row) return null;

  const entry = getCatalogEntry(row.integration_key);
  if (!entry) return null;

  if (entry.scope === 'system') {
    if (!isAdminUser(resolveWaId({ userId, waId }))) return null;
    if (!isSystemConfigured(entry)) return null;
  } else {
    const userRow = getUserIntegration(userId, entry.key);
    if (!userRow || userRow.status !== 'connected') return null;
  }

  return { row, entry };
}

export async function executeMcpTool({
  userId,
  waId,
  namespacedName,
  args = {},
}) {
  const found = await findMcpToolForUser({ userId, waId, namespacedName });
  if (!found) throw new Error('This integration tool is no longer available');

  const { row, entry } = found;
  const auth = await resolveAuth(entry, { userId, waId });

  try {
    const result = await callMcpTool({
      serverUrl: entry.serverUrl,
      headers: auth.headers,
      name: row.remote_name,
      args,
    });
    recordAudit({
      userId,
      integrationKey: entry.key,
      action: 'tool_called',
      detail: { tool: row.remote_name },
    });
    return result;
  } catch (error) {
    if (isUnauthorized(error) || isReauthError(error)) {
      await markNeedsReauth(entry, userId, error);
    }
    recordAudit({
      userId,
      integrationKey: entry.key,
      action: 'tool_failed',
      detail: { tool: row.remote_name, error: String(error.message).slice(0, 300) },
    });
    throw error;
  }
}

export async function connectApiKeyIntegration({
  userId,
  integrationKey,
  token,
  accountLabel = null,
}) {
  ensureCatalogSynced();
  const entry = getCatalogEntry(integrationKey);
  if (!entry || entry.scope !== 'user' || entry.authType !== 'api_key') {
    throw new Error('This integration does not accept an API token');
  }

  const value = String(token ?? '').trim();
  if (value.length < 10) throw new Error('The token looks too short');
  if (value.length > 500) throw new Error('The token is too long');

  const headers = mergeHeaders(entry, `Bearer ${value}`);
  const rawTools = await listMcpTools({ serverUrl: entry.serverUrl, headers });
  if (!rawTools.length) {
    throw new Error('The token worked, but this server exposed no tools');
  }

  upsertUserIntegration({
    userId,
    integrationKey,
    status: 'connected',
    accountLabel: accountLabel ? String(accountLabel).slice(0, 120) : 'Connected',
    credentials: { token: value },
    scopes: [],
  });

  const filtered = filterMcpTools(entry, rawTools, {
    allowlist: entry.toolAllowlist ?? null,
    denylist: entry.toolDenylist ?? null,
    allowWrite: true,
    limit: config.integrations.maxToolsPerIntegration,
  });
  replaceToolCache({
    userId,
    integrationKey,
    tools: filtered.map((tool) => convertMcpTool(entry, tool)),
  });

  recordAudit({ userId, integrationKey, action: 'connected', detail: { authType: 'api_key' } });
  return { entry, toolCount: filtered.length };
}

export function disconnectIntegration({ userId, integrationKey }) {
  ensureCatalogSynced();
  const entry = getCatalogEntry(integrationKey);
  if (!entry) throw new Error('Unknown integration');
  if (entry.scope === 'system') throw new Error('System integrations cannot be disconnected here');

  deleteUserIntegration(userId, integrationKey);
  recordAudit({ userId, integrationKey, action: 'disconnected' });
}

export function createConnectionLink({ userId }) {
  cleanupExpiredConnectTokens();
  const created = createConnectToken({ userId });
  createConnectTokenRecord({
    userId,
    tokenHash: created.tokenHash,
    expiresAt: created.expiresAt,
  });
  recordAudit({ userId, action: 'connect_link_created' });
  return {
    url: `${config.appBaseUrl}/connect/${created.token}`,
    expiresAt: created.expiresAt,
  };
}

export function consumeConnectionLink(token) {
  const verification = verifyConnectToken(token);
  if (!verification.ok) {
    const error = new Error(
      verification.reason === 'expired' ? 'This link has expired' : 'This link is invalid'
    );
    error.code = verification.reason;
    throw error;
  }

  const row = consumeConnectToken(hashToken(token));
  if (!row) {
    const error = new Error('This link was already used or has expired');
    error.code = 'used_or_expired';
    throw error;
  }
  return row;
}

export async function startOAuthConnection({ userId, integrationKey }) {
  ensureCatalogSynced();
  const entry = getCatalogEntry(integrationKey);
  if (!entry || entry.scope !== 'user' || entry.authType !== 'oauth') {
    throw new Error('This integration does not use OAuth');
  }
  if (!oauthIsConfigured(entry)) {
    const error = new Error(`${entry.name} OAuth is not configured yet`);
    error.code = 'oauth_not_configured';
    throw error;
  }

  cleanupExpiredOAuthStates();
  const start = await buildOAuthStart(entry, { userId });
  createOAuthStateRecord({
    state: start.state,
    userId,
    integrationKey,
    codeVerifier: start.codeVerifier,
    clientSecret: start.clientSecret,
    redirectUri: start.redirectUri,
    resource: start.resource,
    clientId: start.clientId,
    tokenEndpoint: start.tokenEndpoint,
    authorizationEndpoint: start.authorizationEndpoint,
    scope: start.scope,
    expiresAt: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
  });
  recordAudit({ userId, integrationKey, action: 'oauth_started' });
  return { url: start.authorizationUrl, redirectUri: start.redirectUri };
}

export async function completeOAuthConnection({ provider, state, code }) {
  ensureCatalogSynced();
  const oauthState = consumeOAuthState(state);
  if (!oauthState) throw new Error('This authorization link is invalid or expired');

  const entry = getCatalogEntry(oauthState.integration_key);
  if (!entry || entry.provider !== provider) {
    throw new Error('This authorization link does not match the provider');
  }

  const result = await exchangeOAuthCode(entry, oauthState, code);
  upsertUserIntegration({
    userId: oauthState.user_id,
    integrationKey: entry.key,
    status: 'connected',
    accountLabel: result.accountLabel || entry.name,
    credentials: result.credentials,
    tokenExpiresAt: result.credentials.expiresAt,
    scopes: result.scopes,
  });

  let toolCount = 0;
  let warning = null;
  try {
    toolCount = (await refreshToolCache({ entry, userId: oauthState.user_id })).length;
  } catch (error) {
    warning = error.message;
    logger.warn('OAuth connected but tool discovery failed', {
      integration: entry.key,
      message: error.message,
    });
  }

  recordAudit({
    userId: oauthState.user_id,
    integrationKey: entry.key,
    action: 'oauth_connected',
    detail: { accountLabel: result.accountLabel, warning },
  });

  return {
    userId: oauthState.user_id,
    integrationKey: entry.key,
    integrationName: entry.name,
    accountLabel: result.accountLabel,
    toolCount,
    warning,
  };
}

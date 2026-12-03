import {
  discoverOAuthServerInfo,
  registerClient,
  startAuthorization,
} from '@modelcontextprotocol/sdk/client/auth.js';
import { config } from '../config/index.js';
import { randomToken, sha256, toBase64Url } from './crypto.js';

const GOOGLE_AUTHORIZATION_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';

function unique(values) {
  return [...new Set(values.filter(Boolean))];
}

export function oauthRedirectUri(entry) {
  if (entry.provider === 'google') return config.integrations.google.redirectUri;
  return `${config.appBaseUrl}/oauth/${entry.provider}/callback`;
}

export function pkcePair() {
  const verifier = randomToken(48);
  const challenge = toBase64Url(sha256(verifier));
  return { verifier, challenge };
}

function normalizeTokens(payload, extra = {}) {
  if (!payload?.access_token) {
    const reason = payload?.error_description || payload?.error || 'no access token returned';
    throw new Error(`OAuth token response failed: ${reason}`);
  }
  const expiresIn = Number(payload.expires_in);
  return {
    accessToken: payload.access_token,
    refreshToken: payload.refresh_token || null,
    tokenType: payload.token_type || 'Bearer',
    scope: payload.scope || null,
    expiresAt: Number.isFinite(expiresIn) && expiresIn > 0
      ? new Date(Date.now() + expiresIn * 1000).toISOString()
      : null,
    ...extra,
  };
}

async function postTokenRequest(endpoint, params) {
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      accept: 'application/json',
    },
    body: params,
    signal: AbortSignal.timeout(config.integrations.requestTimeoutMs),
  });

  let payload;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  if (!response.ok) {
    const message = payload?.error_description || payload?.error || `HTTP ${response.status}`;
    const error = new Error(`OAuth token exchange failed: ${message}`);
    error.status = response.status;
    error.code = 'oauth_failed';
    throw error;
  }
  return payload;
}

export async function buildOAuthStart(entry, { userId, state = randomToken(24) } = {}) {
  if (entry.provider === 'google') {
    if (!config.integrations.google.clientId || !config.integrations.google.clientSecret) {
      const error = new Error('Google OAuth client is not configured');
      error.code = 'oauth_not_configured';
      throw error;
    }

    const redirectUri = oauthRedirectUri(entry);
    const { verifier, challenge } = pkcePair();
    const scope = unique([
      'openid',
      'email',
      ...(entry.scopes ?? []),
    ]).join(' ');
    const url = new URL(GOOGLE_AUTHORIZATION_ENDPOINT);
    url.searchParams.set('client_id', config.integrations.google.clientId);
    url.searchParams.set('redirect_uri', redirectUri);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', scope);
    url.searchParams.set('state', state);
    url.searchParams.set('access_type', 'offline');
    url.searchParams.set('prompt', 'consent');
    url.searchParams.set('include_granted_scopes', 'true');
    url.searchParams.set('code_challenge', challenge);
    url.searchParams.set('code_challenge_method', 'S256');

    return {
      authorizationUrl: url.toString(),
      state,
      codeVerifier: verifier,
      clientId: config.integrations.google.clientId,
      clientSecret: config.integrations.google.clientSecret,
      tokenEndpoint: GOOGLE_TOKEN_ENDPOINT,
      authorizationEndpoint: GOOGLE_AUTHORIZATION_ENDPOINT,
      redirectUri,
      resource: null,
      scope,
      userId,
    };
  }

  if (entry.provider === 'notion') {
    const redirectUri = oauthRedirectUri(entry);
    const info = await discoverOAuthServerInfo(entry.serverUrl);
    const metadata = info.authorizationServerMetadata;
    if (!metadata?.authorization_endpoint || !metadata?.token_endpoint) {
      const error = new Error('Notion OAuth metadata discovery failed');
      error.code = 'oauth_discovery_failed';
      throw error;
    }

    const scope = unique(entry.scopes ?? []).join(' ');
    const clientInformation = await registerClient(info.authorizationServerUrl, {
      metadata,
      clientMetadata: {
        client_name: 'WhatsApp AI Agent',
        redirect_uris: [redirectUri],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'client_secret_post',
        ...(scope ? { scope } : {}),
      },
      ...(scope ? { scope } : {}),
    });

    const resource = info.resourceMetadata?.resource || entry.serverUrl;
    const authorization = await startAuthorization(info.authorizationServerUrl, {
      metadata,
      clientInformation,
      redirectUrl: redirectUri,
      scope,
      state,
      resource,
    });

    return {
      authorizationUrl: authorization.authorizationUrl.toString(),
      state,
      codeVerifier: authorization.codeVerifier,
      clientId: clientInformation.client_id,
      clientSecret: clientInformation.client_secret ?? null,
      tokenEndpoint: metadata.token_endpoint,
      authorizationEndpoint: metadata.authorization_endpoint,
      redirectUri,
      resource,
      scope,
      userId,
    };
  }

  const error = new Error(`OAuth is not supported for ${entry.key}`);
  error.code = 'oauth_unsupported';
  throw error;
}

async function fetchGoogleEmail(accessToken) {
  try {
    const response = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(config.integrations.requestTimeoutMs),
    });
    if (!response.ok) return null;
    const payload = await response.json();
    return payload?.email ?? null;
  } catch {
    return null;
  }
}

export async function exchangeOAuthCode(entry, stateRecord, code) {
  const params = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: stateRecord.redirect_uri,
    client_id: stateRecord.client_id,
  });
  if (stateRecord.clientSecret) params.set('client_secret', stateRecord.clientSecret);
  if (stateRecord.codeVerifier) params.set('code_verifier', stateRecord.codeVerifier);
  if (stateRecord.resource) params.set('resource', stateRecord.resource);

  const payload = await postTokenRequest(stateRecord.token_endpoint, params);
  const credentials = normalizeTokens(payload, {
    tokenEndpoint: stateRecord.token_endpoint,
    clientId: stateRecord.client_id,
    clientSecret: stateRecord.clientSecret,
    resource: stateRecord.resource,
  });

  let accountLabel = null;
  if (entry.provider === 'google') accountLabel = await fetchGoogleEmail(credentials.accessToken);
  if (entry.provider === 'notion') {
    accountLabel = payload?.workspace_name || payload?.owner?.workspace_name || null;
  }

  return { credentials, accountLabel, scopes: credentials.scope ? credentials.scope.split(' ') : entry.scopes };
}

export function credentialsNeedRefresh(credentials, skewSeconds = 90) {
  if (!credentials?.accessToken) return true;
  if (!credentials.expiresAt) return false;
  return new Date(credentials.expiresAt).getTime() - Date.now() < skewSeconds * 1000;
}

export async function refreshOAuthCredentials(entry, credentials) {
  if (!credentials?.refreshToken) {
    const error = new Error('This connection needs to be authorized again');
    error.code = 'reauth_required';
    throw error;
  }

  const clientId =
    entry.provider === 'google' ? config.integrations.google.clientId : credentials.clientId;
  const clientSecret =
    entry.provider === 'google' ? config.integrations.google.clientSecret : credentials.clientSecret;

  const params = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: credentials.refreshToken,
    client_id: clientId,
  });
  if (clientSecret) params.set('client_secret', clientSecret);
  if (entry.provider === 'notion' && credentials.resource) {
    params.set('resource', credentials.resource);
  }

  let payload;
  try {
    payload = await postTokenRequest(
      credentials.tokenEndpoint ||
        (entry.provider === 'google' ? GOOGLE_TOKEN_ENDPOINT : null),
      params
    );
  } catch (error) {
    const permanent =
      error?.status === 400 ||
      error?.status === 401 ||
      /invalid_grant|invalid_client|unauthorized/i.test(String(error?.message ?? ''));
    error.code = permanent ? 'reauth_required' : 'oauth_refresh_failed';
    throw error;
  }

  const refreshed = normalizeTokens(payload, {
    tokenEndpoint: credentials.tokenEndpoint,
    clientId,
    clientSecret,
    resource: credentials.resource,
  });

  return {
    ...credentials,
    ...refreshed,
    refreshToken: refreshed.refreshToken || credentials.refreshToken,
    tokenEndpoint: credentials.tokenEndpoint,
    clientId,
    clientSecret,
    resource: credentials.resource,
  };
}

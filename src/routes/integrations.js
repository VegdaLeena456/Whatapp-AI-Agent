import { Router } from 'express';
import { config } from '../config/index.js';
import { getUserById } from '../memory/repositories/users.js';
import {
  completeOAuthConnection,
  connectApiKeyIntegration,
  consumeConnectionLink,
  disconnectIntegration,
  listAvailableIntegrations,
  startOAuthConnection,
} from '../integrations/service.js';
import {
  clearSessionCookieHeader,
  createSessionValue,
  sessionCookieHeader,
  sessionFromRequest,
  verifyCsrf,
} from '../integrations/session.js';
import { logger } from '../utils/logger.js';

export const integrationsRouter = Router();

const STYLE = `
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body {
    margin: 0; padding: 24px 16px 48px;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
    background: #f6f7f9; color: #111827; line-height: 1.45;
  }
  main { max-width: 760px; margin: 0 auto; }
  h1 { font-size: 1.55rem; margin: 0 0 6px; }
  h2 { font-size: 1.05rem; margin: 0 0 4px; }
  p { margin: 6px 0; }
  .muted { color: #6b7280; font-size: 0.92rem; }
  .card {
    background: #fff; border: 1px solid #e5e7eb; border-radius: 14px;
    padding: 16px; margin: 14px 0; box-shadow: 0 1px 2px rgba(0,0,0,0.03);
  }
  .head { display: flex; gap: 12px; align-items: flex-start; justify-content: space-between; }
  .badge {
    display: inline-block; font-size: 0.76rem; font-weight: 600;
    padding: 3px 8px; border-radius: 999px; background: #eef2ff; color: #3730a3;
    white-space: nowrap;
  }
  .badge.ok { background: #ecfdf5; color: #047857; }
  .badge.warn { background: #fffbeb; color: #b45309; }
  .badge.off { background: #f3f4f6; color: #4b5563; }
  form { margin: 10px 0 0; }
  label { display: block; font-size: 0.86rem; font-weight: 600; margin: 10px 0 4px; }
  input[type=text], input[type=password] {
    width: 100%; padding: 10px 12px; border: 1px solid #d1d5db; border-radius: 9px;
    font-size: 0.95rem; background: #fff;
  }
  button {
    border: 0; border-radius: 9px; padding: 10px 14px; font-weight: 650;
    font-size: 0.92rem; cursor: pointer; background: #111827; color: #fff;
  }
  button.secondary { background: #fff; color: #111827; border: 1px solid #d1d5db; }
  button:disabled { opacity: 0.55; cursor: not-allowed; }
  .actions { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; margin-top: 12px; }
  .flash { border-radius: 10px; padding: 10px 12px; margin: 10px 0; font-size: 0.92rem; }
  .flash.ok { background: #ecfdf5; color: #065f46; border: 1px solid #a7f3d0; }
  .flash.err { background: #fef2f2; color: #991b1b; border: 1px solid #fecaca; }
  a { color: #1d4ed8; }
  .help { font-size: 0.84rem; color: #6b7280; }
  .divider { height: 1px; background: #f3f4f6; margin: 14px 0; }
`;

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function secure(res) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https://accounts.google.com https://notion.com https://*.notion.com https://notion.so https://*.notion.so; base-uri 'none'; frame-ancestors 'none'"
  );
}

function page({ title, body }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>${escapeHtml(title)}</title>
<style>${STYLE}</style>
</head>
<body><main>${body}</main></body></html>`;
}

function render(res, status, title, body) {
  secure(res);
  return res.status(status).type('html').send(page({ title, body }));
}

function renderError(res, status, message) {
  return render(
    res,
    status,
    'Connection link',
    `<h1>Something needs attention</h1>
     <p>${escapeHtml(message)}</p>
     <p class="muted">Return to WhatsApp and ask the assistant for a new connection link.</p>`
  );
}

function statusBadge(integration) {
  if (integration.system) {
    return integration.configured
      ? '<span class="badge ok">Connected (system)</span>'
      : '<span class="badge off">Not configured</span>';
  }
  if (integration.status === 'connected') return '<span class="badge ok">Connected</span>';
  if (integration.status === 'needs_reauth') return '<span class="badge warn">Reconnect needed</span>';
  if (integration.status === 'error') return '<span class="badge warn">Connection error</span>';
  return '<span class="badge off">Not connected</span>';
}

function apiKeyForm(integration, csrf) {
  return `<form method="post" action="/integrations/connect/api-key" autocomplete="off">
    <input type="hidden" name="_csrf" value="${escapeHtml(csrf)}">
    <input type="hidden" name="integration_key" value="${escapeHtml(integration.key)}">
    <label for="token-${escapeHtml(integration.key)}">${escapeHtml(
      integration.credentialLabel || 'Access token'
    )}</label>
    <input id="token-${escapeHtml(integration.key)}" type="password" name="token"
      required spellcheck="false" autocomplete="off" placeholder="Paste the token here">
    <label for="label-${escapeHtml(integration.key)}">Label (optional)</label>
    <input id="label-${escapeHtml(integration.key)}" type="text" name="account_label"
      maxlength="120" placeholder="For example: work account">
    <div class="actions"><button type="submit">Connect ${escapeHtml(integration.name)}</button></div>
  </form>`;
}

function oauthForm(integration, csrf) {
  return `<form method="post" action="/integrations/oauth/start">
    <input type="hidden" name="_csrf" value="${escapeHtml(csrf)}">
    <input type="hidden" name="integration_key" value="${escapeHtml(integration.key)}">
    <div class="actions"><button type="submit">Connect ${escapeHtml(integration.name)}</button></div>
  </form>`;
}

function disconnectForm(integration, csrf) {
  return `<form method="post" action="/integrations/disconnect">
    <input type="hidden" name="_csrf" value="${escapeHtml(csrf)}">
    <input type="hidden" name="integration_key" value="${escapeHtml(integration.key)}">
    <div class="actions"><button class="secondary" type="submit">Disconnect</button></div>
  </form>`;
}

function renderCard(integration, csrf) {
  const parts = [
    `<div class="head"><div><h2>${escapeHtml(integration.name)}</h2>
      <p class="muted">${escapeHtml(integration.description || '')}</p></div>
      ${statusBadge(integration)}</div>`,
  ];

  if (integration.accountLabel) {
    parts.push(`<p class="help">Account: ${escapeHtml(integration.accountLabel)}</p>`);
  }
  if (integration.lastError) {
    parts.push(`<p class="help">Last error: ${escapeHtml(integration.lastError)}</p>`);
  }

  if (integration.system) {
    parts.push(
      `<p class="help">This project-wide integration is available only to the admin WhatsApp account. It is managed with the server's Kapso API key.</p>`
    );
    if (integration.docsUrl) {
      parts.push(`<p><a href="${escapeHtml(integration.docsUrl)}" rel="noreferrer">Documentation</a></p>`);
    }
    return `<section class="card">${parts.join('')}</section>`;
  }

  parts.push('<div class="divider"></div>');

  if (integration.status === 'connected') {
    parts.push(disconnectForm(integration, csrf));
  } else if (integration.authType === 'api_key') {
    parts.push(apiKeyForm(integration, csrf));
  } else if (integration.authType === 'oauth') {
    parts.push(
      integration.oauthReady
        ? oauthForm(integration, csrf)
        : '<p class="help">OAuth is not configured on this server yet.</p>'
    );
  }

  if (integration.credentialHelp) {
    parts.push(`<p class="help">${escapeHtml(integration.credentialHelp)}</p>`);
  }
  if (integration.docsUrl) {
    parts.push(`<p><a href="${escapeHtml(integration.docsUrl)}" rel="noreferrer">Setup guide</a></p>`);
  }

  return `<section class="card">${parts.join('')}</section>`;
}

function renderPortal(req, res, session) {
  const user = getUserById(session.userId);
  if (!user) return renderError(res, 401, 'This connection session is no longer valid.');

  const integrations = listAvailableIntegrations({
    userId: session.userId,
    waId: user.wa_id,
  }).filter((integration) => !integration.hidden);

  const connectedKey = String(req.query.connected || '');
  const error = String(req.query.error || '');
  const flash = [];

  if (connectedKey) {
    const found = integrations.find((integration) => integration.key === connectedKey);
    flash.push(
      `<div class="flash ok">Connected${found ? `: ${escapeHtml(found.name)}` : ''}. You can return to WhatsApp.</div>`
    );
  }
  if (error) {
    flash.push(`<div class="flash err">${escapeHtml(error.slice(0, 400))}</div>`);
  }

  const cards = integrations.map((integration) => renderCard(integration, session.csrf)).join('');
  const body = `<h1>Connected apps</h1>
    <p class="muted">Link external apps to your WhatsApp assistant. Read actions are immediate; write actions ask for confirmation in chat.</p>
    ${flash.join('')}
    ${cards || '<p class="muted">No integrations are available.</p>'}
    <p class="help">This page is private to the WhatsApp account that opened the one-time link. Close it when you are done.</p>`;

  return render(res, 200, 'Connected apps', body);
}

function requirePortalSession(req, res) {
  const session = sessionFromRequest(req);
  if (!session) {
    renderError(res, 401, 'This link is invalid or has expired.');
    return null;
  }
  req.integrationSession = session;
  return session;
}

integrationsRouter.get('/connect/:token', (req, res) => {
  secure(res);
  try {
    const row = consumeConnectionLink(String(req.params.token || ''));
    const session = createSessionValue({ userId: row.user_id });
    res.setHeader('Set-Cookie', sessionCookieHeader({ ...session, req }));
    return res.redirect(303, '/integrations');
  } catch (error) {
    logger.warn('Connection link rejected', { reason: error.code || error.message });
    return renderError(res, 400, error.message || 'This link is invalid or has expired.');
  }
});

integrationsRouter.get('/integrations', (req, res) => {
  const session = requirePortalSession(req, res);
  if (!session) return undefined;
  return renderPortal(req, res, session);
});

integrationsRouter.post('/integrations/connect/api-key', async (req, res) => {
  const session = requirePortalSession(req, res);
  if (!session) return undefined;
  if (!verifyCsrf(req, req.body?._csrf)) return renderError(res, 403, 'Invalid request token.');
  if (!config.integrations.enabled) return renderError(res, 403, 'Connections are disabled.');

  const integrationKey = String(req.body?.integration_key || '');
  try {
    await connectApiKeyIntegration({
      userId: session.userId,
      integrationKey,
      token: req.body?.token,
      accountLabel: req.body?.account_label,
    });
    return res.redirect(303, `/integrations?connected=${encodeURIComponent(integrationKey)}`);
  } catch (error) {
    logger.warn('API key connection failed', {
      integration: integrationKey,
      message: error.message,
    });
    return res.redirect(
      303,
      `/integrations?error=${encodeURIComponent(String(error.message || 'Connection failed').slice(0, 400))}`
    );
  }
});

integrationsRouter.post('/integrations/oauth/start', async (req, res) => {
  const session = requirePortalSession(req, res);
  if (!session) return undefined;
  if (!verifyCsrf(req, req.body?._csrf)) return renderError(res, 403, 'Invalid request token.');
  if (!config.integrations.enabled) return renderError(res, 403, 'Connections are disabled.');

  const integrationKey = String(req.body?.integration_key || '');
  try {
    const start = await startOAuthConnection({ userId: session.userId, integrationKey });
    return res.redirect(303, start.url);
  } catch (error) {
    logger.warn('OAuth start failed', { integration: integrationKey, message: error.message });
    return res.redirect(
      303,
      `/integrations?error=${encodeURIComponent(String(error.message || 'Could not start OAuth').slice(0, 400))}`
    );
  }
});

integrationsRouter.post('/integrations/disconnect', (req, res) => {
  const session = requirePortalSession(req, res);
  if (!session) return undefined;
  if (!verifyCsrf(req, req.body?._csrf)) return renderError(res, 403, 'Invalid request token.');

  const integrationKey = String(req.body?.integration_key || '');
  try {
    disconnectIntegration({ userId: session.userId, integrationKey });
    return res.redirect(303, '/integrations');
  } catch (error) {
    return res.redirect(
      303,
      `/integrations?error=${encodeURIComponent(String(error.message || 'Could not disconnect').slice(0, 400))}`
    );
  }
});

integrationsRouter.get('/oauth/:provider/callback', async (req, res) => {
  secure(res);
  const provider = String(req.params.provider || '');
  const error = String(req.query.error || '');
  if (error) {
    return renderError(res, 400, `Authorization was cancelled or failed: ${error}`);
  }

  const state = String(req.query.state || '');
  const code = String(req.query.code || '');
  if (!state || !code) return renderError(res, 400, 'The authorization response is incomplete.');

  try {
    const result = await completeOAuthConnection({ provider, state, code });
    const session = createSessionValue({ userId: result.userId });
    res.setHeader('Set-Cookie', sessionCookieHeader({ ...session, req }));
    const suffix = result.warning ? `&error=${encodeURIComponent(result.warning.slice(0, 300))}` : '';
    return res.redirect(
      303,
      `/integrations?connected=${encodeURIComponent(result.integrationKey)}${suffix}`
    );
  } catch (oauthError) {
    logger.warn('OAuth callback failed', { provider, message: oauthError.message });
    return renderError(res, 400, oauthError.message || 'Authorization failed.');
  }
});

integrationsRouter.post('/integrations/logout', (req, res) => {
  res.setHeader('Set-Cookie', clearSessionCookieHeader(req));
  return res.redirect(303, '/');
});

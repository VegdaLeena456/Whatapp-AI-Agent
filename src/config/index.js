import 'dotenv/config';

const PLACEHOLDER_PREFIX = /^(your|changeme|replace|example|placeholder|xxx|<)/i;

function parseBool(value, fallback = false) {
  if (value === undefined || value === null || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase());
}

/**
 * A value is considered "usable" when it exists and does not look like the
 * placeholder text shipped in .env.example.
 */
export function isUsable(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (PLACEHOLDER_PREFIX.test(trimmed)) return false;
  if (/\s/.test(trimmed)) return false;
  return true;
}

function trimTrailingSlash(url) {
  return String(url || '').replace(/\/+$/, '');
}

function parseList(value) {
  return String(value || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

function isHttpUrl(value) {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

const port = Number.parseInt(process.env.PORT || '3000', 10);
const railwayDomain = process.env.RAILWAY_PUBLIC_DOMAIN
  ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}`
  : '';
const appBaseUrl = trimTrailingSlash(
  process.env.APP_BASE_URL || railwayDomain || `http://localhost:${port}`
);

export const config = {
  env: process.env.NODE_ENV || 'development',
  port,
  appBaseUrl,
  kapso: {
    apiKey: process.env.KAPSO_API_KEY || '',
    apiBaseUrl: trimTrailingSlash(process.env.KAPSO_API_BASE_URL || 'https://api.kapso.ai'),
    projectId: process.env.KAPSO_PROJECT_ID || '',
    phoneNumberId: process.env.KAPSO_PHONE_NUMBER_ID || '',
    webhookSecret: process.env.KAPSO_WEBHOOK_SECRET || '',
  },
  gemini: {
    apiKey: process.env.GEMINI_API_KEY || '',
    model: process.env.GEMINI_MODEL || '',
  },
  db: {
    path: process.env.SQLITE_PATH || './data/agent.sqlite',
  },
  agent: {
    timezone: process.env.DEFAULT_TIMEZONE || 'Asia/Kolkata',
    confirmationTtlSeconds: Number.parseInt(process.env.CONFIRMATION_TTL_SECONDS || '600', 10),
    rateLimit: {
      windowSeconds: Number.parseInt(process.env.RATE_LIMIT_WINDOW_SECONDS || '60', 10),
      maxMessages: Number.parseInt(process.env.RATE_LIMIT_MAX_MESSAGES || '15', 10),
    },
  },
  reminders: {
    enabled: parseBool(process.env.REMINDER_SCHEDULER_ENABLED, true),
    pollSeconds: Number.parseInt(process.env.REMINDER_POLL_SECONDS || '30', 10),
  },
  media: {
    // Gemini inline data must stay well below its request limit.
    maxInlineBytes: Number.parseInt(process.env.MEDIA_MAX_INLINE_BYTES || '15728640', 10),
    downloadTimeoutMs: Number.parseInt(process.env.MEDIA_DOWNLOAD_TIMEOUT_MS || '15000', 10),
    contextMinutes: Number.parseInt(process.env.MEDIA_CONTEXT_MINUTES || '30', 10),
  },
  features: {
    webSearch: parseBool(process.env.WEB_SEARCH_ENABLED, false),
  },
  integrations: {
    enabled: parseBool(process.env.INTEGRATIONS_ENABLED, true),
    tokenEncryptionKey: process.env.TOKEN_ENCRYPTION_KEY || '',
    connectTokenSecret: process.env.CONNECT_TOKEN_SECRET || '',
    connectLinkTtlSeconds: Number.parseInt(process.env.CONNECT_LINK_TTL_SECONDS || '600', 10),
    connectSessionTtlSeconds: Number.parseInt(
      process.env.CONNECT_SESSION_TTL_SECONDS || '900',
      10
    ),
    toolCacheTtlSeconds: Number.parseInt(process.env.MCP_TOOL_CACHE_TTL_SECONDS || '3600', 10),
    requestTimeoutMs: Number.parseInt(process.env.MCP_REQUEST_TIMEOUT_MS || '20000', 10),
    maxToolsPerIntegration: Number.parseInt(process.env.MCP_MAX_TOOLS_PER_INTEGRATION || '40', 10),
    maxToolsTotal: Number.parseInt(process.env.MCP_MAX_TOOLS_TOTAL || '64', 10),
    adminWaIds: parseList(process.env.INTEGRATION_ADMIN_WA_IDS).map((id) =>
      id.replace(/[^\d]/g, '')
    ),
    kapso: {
      enabled: parseBool(process.env.KAPSO_MCP_ENABLED, true),
      allowWrite: parseBool(process.env.KAPSO_MCP_ALLOW_WRITE, false),
      allowlist: parseList(process.env.KAPSO_MCP_ALLOWLIST),
    },
    google: {
      clientId: process.env.GOOGLE_CLIENT_ID || '',
      clientSecret: process.env.GOOGLE_CLIENT_SECRET || '',
      redirectUri:
        process.env.GOOGLE_REDIRECT_URI || `${appBaseUrl}/oauth/google/callback`,
    },
  },
};

/**
 * Returns a list of human-readable configuration problems.
 * Never includes the actual secret values.
 */
export function getConfigIssues() {
  const issues = [];

  if (!isUsable(config.kapso.apiKey)) {
    issues.push('KAPSO_API_KEY is missing or looks like a placeholder');
  }
  if (!isUsable(config.kapso.projectId)) {
    issues.push('KAPSO_PROJECT_ID is missing');
  }
  if (!isUsable(config.kapso.phoneNumberId)) {
    issues.push('KAPSO_PHONE_NUMBER_ID is missing');
  }
  if (!isUsable(config.gemini.apiKey)) {
    issues.push('GEMINI_API_KEY is missing or looks like a placeholder');
  }
  if (!isUsable(config.gemini.model)) {
    issues.push('GEMINI_MODEL is not set (run: npm run gemini:check)');
  }
  if (!Number.isInteger(config.port) || config.port <= 0 || config.port > 65535) {
    issues.push('PORT must be a number between 1 and 65535');
  }
  if (!config.db.path) {
    issues.push('SQLITE_PATH is empty');
  }
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: config.agent.timezone });
  } catch {
    issues.push('DEFAULT_TIMEZONE is not a valid IANA timezone');
  }
  if (!Number.isInteger(config.agent.confirmationTtlSeconds) || config.agent.confirmationTtlSeconds < 30) {
    issues.push('CONFIRMATION_TTL_SECONDS must be an integer of at least 30');
  }
  if (!Number.isInteger(config.agent.rateLimit.windowSeconds) || config.agent.rateLimit.windowSeconds < 1) {
    issues.push('RATE_LIMIT_WINDOW_SECONDS must be a positive integer');
  }
  if (!Number.isInteger(config.agent.rateLimit.maxMessages) || config.agent.rateLimit.maxMessages < 1) {
    issues.push('RATE_LIMIT_MAX_MESSAGES must be a positive integer');
  }
  if (!Number.isInteger(config.reminders.pollSeconds) || config.reminders.pollSeconds < 5) {
    issues.push('REMINDER_POLL_SECONDS must be an integer of at least 5');
  }
  if (!Number.isInteger(config.media.maxInlineBytes) || config.media.maxInlineBytes < 1024) {
    issues.push('MEDIA_MAX_INLINE_BYTES must be an integer of at least 1024');
  }
  if (!Number.isInteger(config.media.downloadTimeoutMs) || config.media.downloadTimeoutMs < 1000) {
    issues.push('MEDIA_DOWNLOAD_TIMEOUT_MS must be an integer of at least 1000');
  }
  if (!Number.isInteger(config.media.contextMinutes) || config.media.contextMinutes < 1) {
    issues.push('MEDIA_CONTEXT_MINUTES must be positive');
  }

  if (!isHttpUrl(config.appBaseUrl)) {
    issues.push('APP_BASE_URL must be an absolute http(s) URL');
  } else if (
    config.env === 'production' &&
    !config.appBaseUrl.startsWith('https://') &&
    !/^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(config.appBaseUrl)
  ) {
    issues.push('APP_BASE_URL should use https in production');
  }

  if (config.integrations.enabled) {
    if (!isUsable(config.integrations.tokenEncryptionKey)) {
      issues.push('TOKEN_ENCRYPTION_KEY is required when integrations are enabled');
    }
    if (!isUsable(config.integrations.connectTokenSecret)) {
      issues.push('CONNECT_TOKEN_SECRET is required when integrations are enabled');
    }
    if (config.integrations.kapso.enabled && config.integrations.adminWaIds.length === 0) {
      issues.push(
        'INTEGRATION_ADMIN_WA_IDS is empty; Kapso system tools are hidden from everyone'
      );
    }
    if (
      !Number.isInteger(config.integrations.connectLinkTtlSeconds) ||
      config.integrations.connectLinkTtlSeconds < 60
    ) {
      issues.push('CONNECT_LINK_TTL_SECONDS must be an integer of at least 60');
    }
    if (
      !Number.isInteger(config.integrations.connectSessionTtlSeconds) ||
      config.integrations.connectSessionTtlSeconds < 60
    ) {
      issues.push('CONNECT_SESSION_TTL_SECONDS must be an integer of at least 60');
    }
    if (
      !Number.isInteger(config.integrations.toolCacheTtlSeconds) ||
      config.integrations.toolCacheTtlSeconds < 60
    ) {
      issues.push('MCP_TOOL_CACHE_TTL_SECONDS must be an integer of at least 60');
    }
    if (
      !Number.isInteger(config.integrations.requestTimeoutMs) ||
      config.integrations.requestTimeoutMs < 1000
    ) {
      issues.push('MCP_REQUEST_TIMEOUT_MS must be an integer of at least 1000');
    }
    if (
      !Number.isInteger(config.integrations.maxToolsPerIntegration) ||
      config.integrations.maxToolsPerIntegration < 1 ||
      config.integrations.maxToolsPerIntegration > 100
    ) {
      issues.push('MCP_MAX_TOOLS_PER_INTEGRATION must be between 1 and 100');
    }
    if (
      !Number.isInteger(config.integrations.maxToolsTotal) ||
      config.integrations.maxToolsTotal < 1 ||
      config.integrations.maxToolsTotal > 128
    ) {
      issues.push('MCP_MAX_TOOLS_TOTAL must be between 1 and 128');
    }
    if (config.integrations.google.clientId && !config.integrations.google.clientSecret) {
      issues.push('GOOGLE_CLIENT_SECRET is required when GOOGLE_CLIENT_ID is set');
    }
    if (config.integrations.google.clientSecret && !config.integrations.google.clientId) {
      issues.push('GOOGLE_CLIENT_ID is required when GOOGLE_CLIENT_SECRET is set');
    }
  }

  return issues;
}

/** Throws if required configuration is missing. Used by scripts. */
export function assertConfig() {
  const issues = getConfigIssues();
  if (issues.length > 0) {
    throw new Error(`Configuration problems:\n - ${issues.join('\n - ')}`);
  }
}

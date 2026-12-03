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

export const config = {
  env: process.env.NODE_ENV || 'development',
  port: Number.parseInt(process.env.PORT || '3000', 10),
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

  return issues;
}

/** Throws if required configuration is missing. Used by scripts. */
export function assertConfig() {
  const issues = getConfigIssues();
  if (issues.length > 0) {
    throw new Error(`Configuration problems:\n - ${issues.join('\n - ')}`);
  }
}

import { Router } from 'express';
import { config, getConfigIssues } from '../config/index.js';
import { pingDb } from '../memory/db.js';

export const healthRouter = Router();

healthRouter.get('/health', (req, res) => {
  const databaseOk = pingDb();
  const issues = getConfigIssues();
  const webhookConfigured = Boolean(config.kapso.webhookSecret);
  const integrationsConfigured = Boolean(
    config.integrations.tokenEncryptionKey && config.integrations.connectTokenSecret
  );

  res.status(databaseOk ? 200 : 503).json({
    status: databaseOk ? 'ok' : 'error',
    uptimeSeconds: Math.round(process.uptime()),
    timestamp: new Date().toISOString(),
    checks: {
      database: databaseOk ? 'ok' : 'error',
      configuration: issues.length === 0 ? 'ok' : 'warnings',
      webhook: webhookConfigured ? 'ok' : 'not_configured',
      integrations: config.integrations.enabled
        ? integrationsConfigured
          ? 'ok'
          : 'not_configured'
        : 'disabled',
    },
    warnings: issues,
  });
});

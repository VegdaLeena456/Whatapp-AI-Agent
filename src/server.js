import { unlinkSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import express from 'express';
import { config, getConfigIssues } from './config/index.js';
import { ensureCatalogSynced } from './integrations/service.js';
import { closeDb, getDb } from './memory/db.js';
import { runMigrations } from './memory/migrate.js';
import { startReminderScheduler, stopReminderScheduler } from './reminders/scheduler.js';
import { healthRouter } from './routes/health.js';
import { integrationsRouter } from './routes/integrations.js';
import { webhookRouter } from './routes/webhook.js';
import { logger } from './utils/logger.js';

const app = express();
app.disable('x-powered-by');

// The webhook is mounted BEFORE express.json(). It uses express.raw() so the
// signature can be checked against the original request bytes.
app.use(webhookRouter);

app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: false, limit: '64kb' }));

app.use(healthRouter);
app.use(integrationsRouter);

app.use((req, res) => {
  res.status(404).json({ error: 'not_found', path: req.path });
});

// eslint-disable-next-line no-unused-vars
app.use((error, req, res, next) => {
  logger.error('Unhandled request error', { message: error.message });
  res.status(500).json({ error: 'internal_error' });
});

const pidPath = resolve(process.cwd(), 'data', 'server.pid');

try {
  const db = getDb();
  const { applied } = runMigrations({ db });
  if (applied.length > 0) {
    logger.info('Database migrations applied', { files: applied });
  }
  if (config.integrations.enabled) {
    ensureCatalogSynced();
    logger.info('Integration catalog ready');
  }
  logger.info('Database ready', { path: config.db.path });
} catch (error) {
  logger.error('Database initialization failed', { message: error.message });
}

const server = app.listen(config.port, () => {
  try {
    writeFileSync(pidPath, String(process.pid));
  } catch (error) {
    logger.warn('Could not write server PID file', { message: error.message });
  }

  logger.info(`Server listening on http://localhost:${config.port}`);

  const issues = getConfigIssues();
  if (issues.length > 0) {
    logger.warn('Configuration warnings (health will show them)', { issues });
  }

  startReminderScheduler();
});

function shutdown(signal) {
  logger.info(`Received ${signal}, shutting down`);
  stopReminderScheduler();
  server.close(() => {
    try {
      unlinkSync(pidPath);
    } catch {
      // ignore missing PID file
    }
    closeDb();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

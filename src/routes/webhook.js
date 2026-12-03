import express, { Router } from 'express';
import { handleInbound } from '../agent/orchestrator.js';
import { config } from '../config/index.js';
import { markEventFailed, markEventProcessed, recordEvent } from '../memory/repositories/events.js';
import { verifySignature } from '../security/webhookSignature.js';
import { logger } from '../utils/logger.js';
import { processIncomingMessage } from '../whatsapp/messageProcessor.js';

export const webhookRouter = Router();

// Raw body is required so the signature is checked against the original bytes.
const rawJson = express.raw({ type: 'application/json', limit: '5mb' });

webhookRouter.post('/webhooks/kapso', rawJson, (req, res) => {
  const verification = verifySignature({
    rawBody: req.body,
    signature: req.get('X-Webhook-Signature'),
    secret: config.kapso.webhookSecret,
  });

  if (!verification.ok) {
    if (verification.reason === 'not_configured') {
      logger.error('Webhook secret is not configured; rejecting delivery');
      return res.status(503).json({ error: 'webhook_not_configured' });
    }
    logger.warn('Rejected webhook delivery', { reason: verification.reason });
    return res.status(401).json({ error: 'invalid_signature' });
  }

  let payload;
  try {
    payload = JSON.parse(req.body.toString('utf8'));
  } catch {
    logger.warn('Rejected webhook with invalid JSON');
    return res.status(400).json({ error: 'invalid_json' });
  }

  const eventType = req.get('X-Webhook-Event') || payload.event || 'unknown';
  const waMessageId = payload?.message?.id ?? null;
  const idempotencyKey =
    req.get('X-Idempotency-Key') || (waMessageId ? `${eventType}:${waMessageId}` : null);

  const { inserted, id } = recordEvent({ idempotencyKey, eventType, waMessageId });

  if (!inserted) {
    logger.info('Duplicate webhook ignored', { eventType, idempotencyKey });
    return res.status(200).json({ received: true, duplicate: true });
  }

  try {
    if (eventType === 'whatsapp.message.received') {
      const summary = processIncomingMessage(payload);
      markEventProcessed(id);
      logger.info('Inbound message stored', summary);

      // Acknowledge Kapso immediately (must be < 10s), then reply in the
      // background so a slow model call cannot trigger webhook retries.
      res.status(200).json({ received: true });
      setImmediate(() => {
        handleInbound({ summary });
      });
      return;
    }

    markEventProcessed(id);
    logger.info('Webhook event acknowledged', { eventType });
    return res.status(200).json({ received: true });
  } catch (error) {
    markEventFailed(id, 'failed');
    logger.error('Webhook processing failed', { eventType, message: error.message });
    // 500 lets Kapso retry transient failures.
    return res.status(500).json({ error: 'processing_failed' });
  }
});

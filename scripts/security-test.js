import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import { rmSync } from 'node:fs';
import { resolve } from 'node:path';

process.env.SQLITE_PATH = './data/security-test.sqlite';
process.env.KAPSO_WEBHOOK_SECRET = 'security-test-secret';
process.env.REMINDER_SCHEDULER_ENABLED = 'false';
process.env.WEB_SEARCH_ENABLED = 'false';
process.env.LOG_LEVEL = 'error';

const dbPath = resolve(process.cwd(), process.env.SQLITE_PATH);
for (const suffix of ['', '-wal', '-shm']) {
  try {
    rmSync(dbPath + suffix, { force: true });
  } catch {
    // ignore cleanup errors
  }
}

let failures = 0;

function check(name, condition, detail = '') {
  if (condition) {
    console.log(`  PASS  ${name}`);
  } else {
    failures += 1;
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

function sign(rawBody, secret) {
  return createHmac('sha256', secret).update(rawBody).digest('hex');
}

async function main() {
  const express = (await import('express')).default;
  const { getDb, closeDb } = await import('../src/memory/db.js');
  const { runMigrations } = await import('../src/memory/migrate.js');
  const { verifySignature } = await import('../src/security/webhookSignature.js');
  const { checkRateLimit, resetRateLimit } = await import('../src/security/rateLimit.js');
  const { recordEvent, markEventFailed, markEventProcessed } = await import(
    '../src/memory/repositories/events.js'
  );
  const { assessInboundMedia } = await import('../src/whatsapp/media.js');
  const { downloadMedia } = await import('../src/whatsapp/mediaDownloader.js');
  const { readabilityOf } = await import('../src/agent/mediaContext.js');
  const { textForGemini } = await import('../src/agent/orchestrator.js');
  const { buildSystemInstruction } = await import('../src/agent/prompt.js');

  const db = getDb();
  runMigrations({ db });

  try {
    const secret = process.env.KAPSO_WEBHOOK_SECRET;
    const rawBody = Buffer.from('{"hello":"world"}');

    console.log('\nWebhook signatures');
    const goodSignature = sign(rawBody, secret);
    check(
      'valid signature is accepted',
      verifySignature({ rawBody, signature: goodSignature, secret }).ok === true
    );
    check(
      'tampered body is rejected',
      verifySignature({
        rawBody: Buffer.from('{"hello":"tampered"}'),
        signature: goodSignature,
        secret,
      }).reason === 'signature_mismatch'
    );
    check(
      'malformed signature is rejected',
      verifySignature({ rawBody, signature: 'not-a-signature', secret }).reason ===
        'invalid_signature_format'
    );
    check(
      'wrong-length signature is rejected',
      verifySignature({ rawBody, signature: 'a'.repeat(64), secret }).reason === 'signature_mismatch'
    );
    check(
      'missing secret is reported',
      verifySignature({ rawBody, signature: goodSignature, secret: '' }).reason === 'not_configured'
    );
    check(
      'empty body is rejected',
      verifySignature({ rawBody: Buffer.alloc(0), signature: goodSignature, secret }).reason ===
        'missing_body'
    );

    console.log('\nRate limiting');
    const rateKey = 'security-test-user';
    resetRateLimit(rateKey);
    const limits = { windowSeconds: 60, max: 2 };
    check('first request is allowed', checkRateLimit(rateKey, limits).allowed === true);
    check('second request is allowed', checkRateLimit(rateKey, limits).allowed === true);
    const third = checkRateLimit(rateKey, limits);
    check('third request is blocked', third.allowed === false);
    check('first block notifies the user', third.notify === true);
    const fourth = checkRateLimit(rateKey, limits);
    check('repeated block does not notify again', fourth.allowed === false && fourth.notify === false);
    resetRateLimit(rateKey);
    check('reset clears the limit', checkRateLimit(rateKey, limits).allowed === true);

    console.log('\nWebhook idempotency');
    const firstEvent = recordEvent({
      idempotencyKey: 'security-test-key',
      eventType: 'test.event',
      waMessageId: null,
    });
    check('first event is inserted', firstEvent.inserted === true && Boolean(firstEvent.id));
    const secondEvent = recordEvent({
      idempotencyKey: 'security-test-key',
      eventType: 'test.event',
      waMessageId: null,
    });
    check('duplicate event is ignored', secondEvent.inserted === false);
    markEventProcessed(firstEvent.id);
    check(
      'event is marked processed',
      db.prepare('SELECT status FROM webhook_events WHERE id = ?').get(firstEvent.id)?.status ===
        'processed'
    );

    const failedEvent = recordEvent({
      idempotencyKey: 'security-test-failed-key',
      eventType: 'test.event',
      waMessageId: null,
    });
    markEventFailed(failedEvent.id, 'failed');
    check(
      'failed event is recorded',
      db.prepare('SELECT status FROM webhook_events WHERE id = ?').get(failedEvent.id)?.status ===
        'failed'
    );

    console.log('\nMedia failure handling');
    check(
      'oversized document is rejected',
      assessInboundMedia({ type: 'document', byteSize: 200 * 1024 * 1024 }).reason === 'too_large'
    );
    check(
      'unsupported document type is rejected',
      readabilityOf({
        media_url: 'https://example.com/file.docx',
        media_content_type:
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        media_byte_size: 1024,
      }).code === 'unsupported_type'
    );

    let insecureRejected = false;
    try {
      await downloadMedia({
        url: 'http://example.com/file.pdf',
        fetchImpl: async () => {
          throw new Error('fetch should not run for insecure URLs');
        },
      });
    } catch (error) {
      insecureRejected = error.code === 'insecure_url';
    }
    check('insecure media URL is rejected before download', insecureRejected);

    let sizeRejected = false;
    try {
      await downloadMedia({
        url: 'https://example.com/huge.pdf',
        maxBytes: 1024,
        fetchImpl: async () =>
          new Response(Buffer.from('tiny'), {
            status: 200,
            headers: {
              'content-type': 'application/pdf',
              'content-length': String(10 * 1024 * 1024),
            },
          }),
      });
    } catch (error) {
      sizeRejected = error.code === 'too_large';
    }
    check('declared oversized media is rejected', sizeRejected);

    console.log('\nPrompt injection safeguards');
    const cleanText = textForGemini({
      content: 'Document attached (report.pdf) URL: https://signed.example/private',
      media_url: 'https://signed.example/private',
      media_filename: 'report.pdf',
    });
    check('signed media URLs are removed before Gemini', !cleanText.includes('https://'));
    check(
      'system prompt treats documents as untrusted',
      /documents.*untrusted data/i.test(buildSystemInstruction())
    );

    console.log('\nWebhook HTTP failures');
    const { webhookRouter } = await import('../src/routes/webhook.js');
    const app = express();
    app.use(webhookRouter);
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const { port } = server.address();
    const url = `http://127.0.0.1:${port}/webhooks/kapso`;

    try {
      let response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      });
      check('missing signature is rejected', response.status === 401);

      response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'X-Webhook-Signature': 'bad' },
        body: '{}',
      });
      check('malformed signature is rejected', response.status === 401);

      const invalidJson = 'not-json';
      response = await fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'X-Webhook-Signature': sign(invalidJson, secret),
        },
        body: invalidJson,
      });
      check('invalid JSON is rejected', response.status === 400);

      const payload = JSON.stringify({ ping: true });
      const headers = {
        'content-type': 'application/json',
        'X-Webhook-Signature': sign(payload, secret),
        'X-Webhook-Event': 'test.event',
        'X-Idempotency-Key': 'security-test-http-key',
      };
      response = await fetch(url, { method: 'POST', headers, body: payload });
      const body = await response.json();
      check('valid test event is acknowledged', response.status === 200 && body.received === true);

      response = await fetch(url, { method: 'POST', headers, body: payload });
      const duplicate = await response.json();
      check('duplicate HTTP delivery is ignored', response.status === 200 && duplicate.duplicate === true);
    } finally {
      await new Promise((resolveClose) => server.close(resolveClose));
    }
  } finally {
    closeDb();
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        rmSync(dbPath + suffix, { force: true });
      } catch {
        // ignore cleanup errors
      }
    }
  }
}

main()
  .then(() => {
    console.log(
      failures === 0 ? '\nAll security tests passed.' : `\n${failures} security test(s) failed.`
    );
    process.exitCode = failures === 0 ? 0 : 1;
  })
  .catch((error) => {
    console.error('\nTest run crashed:', error);
    process.exitCode = 1;
  });

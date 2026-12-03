import { createHmac } from 'node:crypto';
import { config, isUsable } from '../src/config/index.js';
import { closeDb, getDb } from '../src/memory/db.js';

const BASE_URL = `http://localhost:${config.port}`;

function sign(rawBody, secret) {
  return createHmac('sha256', secret).update(rawBody).digest('hex');
}

function samplePayload() {
  const now = Math.floor(Date.now() / 1000).toString();
  return {
    message: {
      id: `wamid.simulated.${Date.now()}`,
      timestamp: now,
      type: 'text',
      text: { body: 'Hello from the Stage 2 simulator!' },
      kapso: {
        direction: 'inbound',
        status: 'received',
        processing_status: 'pending',
        origin: 'cloud_api',
        has_media: false,
        content: 'Hello from the Stage 2 simulator!',
      },
    },
    conversation: {
      id: 'conv_simulated_stage2',
      phone_number: '+15551234567',
      status: 'active',
      phone_number_id: config.kapso.phoneNumberId,
      kapso: { contact_name: 'Stage 2 Tester' },
    },
    is_new_conversation: false,
    phone_number_id: config.kapso.phoneNumberId,
  };
}

async function post(payload, { signature, idempotencyKey }) {
  const body = JSON.stringify(payload);
  const headers = {
    'Content-Type': 'application/json',
    'X-Webhook-Event': 'whatsapp.message.received',
    'X-Webhook-Signature': signature,
    'X-Webhook-Payload-Version': 'v2',
  };
  if (idempotencyKey) headers['X-Idempotency-Key'] = idempotencyKey;

  const response = await fetch(`${BASE_URL}/webhooks/kapso`, {
    method: 'POST',
    headers,
    body,
  });

  let json;
  try {
    json = await response.json();
  } catch {
    json = null;
  }
  return { status: response.status, json };
}

function dbCounts() {
  const db = getDb();
  return {
    events: db.prepare('SELECT COUNT(*) AS n FROM webhook_events').get().n,
    users: db.prepare('SELECT COUNT(*) AS n FROM users').get().n,
    conversations: db.prepare('SELECT COUNT(*) AS n FROM conversations').get().n,
    messages: db.prepare('SELECT COUNT(*) AS n FROM messages').get().n,
  };
}

async function main() {
  if (!isUsable(config.kapso.webhookSecret)) {
    console.error(
      '\n[simulate] KAPSO_WEBHOOK_SECRET is not set. Add a temporary development secret to .env,\n' +
        'start the server, then run: npm run webhook:simulate\n'
    );
    process.exit(1);
  }

  const payload = samplePayload();
  const rawBody = JSON.stringify(payload);
  const signature = sign(rawBody, config.kapso.webhookSecret);
  const idempotencyKey = `whatsapp.message.received:${payload.message.id}`;

  console.log('[simulate] 1) Valid signature (first delivery)');
  console.log(await post(payload, { signature, idempotencyKey }));

  console.log('\n[simulate] 2) Same delivery again (should be duplicate:true)');
  console.log(await post(payload, { signature, idempotencyKey }));

  console.log('\n[simulate] 3) Tampered body with old signature (should be 401)');
  const tampered = { ...payload, message: { ...payload.message, text: { body: 'tampered' } } };
  console.log(await post(tampered, { signature, idempotencyKey: `${idempotencyKey}:bad` }));

  console.log('\n[simulate] Database counts after simulation:');
  console.log(dbCounts());
}

try {
  await main();
} catch (error) {
  console.error('\n[simulate] Failed:', error.message);
  console.error('Is the server running? Start it with: npm start');
  process.exitCode = 1;
} finally {
  closeDb();
}

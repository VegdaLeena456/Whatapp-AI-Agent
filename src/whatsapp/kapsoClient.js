import { WhatsAppClient } from '@kapso/whatsapp-cloud-api';
import { config } from '../config/index.js';

let client;

function getClient() {
  if (!client) {
    client = new WhatsAppClient({
      baseUrl: `${config.kapso.apiBaseUrl}/meta/whatsapp`,
      kapsoApiKey: config.kapso.apiKey,
    });
  }
  return client;
}

function normalizeRecipient(to) {
  return String(to ?? '').replace(/[^\d]/g, '');
}

/**
 * Sends a plain text WhatsApp message through the Kapso Meta proxy.
 * Returns the WhatsApp message id when available.
 */
export async function sendTextMessage({ to, body, phoneNumberId = config.kapso.phoneNumberId }) {
  const recipient = normalizeRecipient(to);
  if (!recipient) throw new Error('Cannot send message: recipient is empty');
  if (!body || !String(body).trim()) throw new Error('Cannot send message: body is empty');

  const response = await getClient().messages.sendText({
    phoneNumberId,
    to: recipient,
    body: String(body),
  });

  return {
    messageId: response?.messages?.[0]?.id ?? null,
    response,
  };
}

/** Splits long text into WhatsApp-safe chunks (limit ~4096 chars). */
export function splitText(text, limit = 4000) {
  const clean = String(text ?? '').trim();
  if (!clean) return [];
  if (clean.length <= limit) return [clean];

  const chunks = [];
  let remaining = clean;

  while (remaining.length > limit) {
    let cut = remaining.lastIndexOf('\n', limit);
    if (cut < limit * 0.5) cut = remaining.lastIndexOf(' ', limit);
    if (cut < limit * 0.5) cut = limit;
    chunks.push(remaining.slice(0, cut).trim());
    remaining = remaining.slice(cut).trim();
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}

/** Sends text, splitting it into multiple messages if needed. */
export async function sendTextInChunks({ to, text, phoneNumberId }) {
  const chunks = splitText(text);
  const messageIds = [];
  for (const chunk of chunks) {
    const result = await sendTextMessage({ to, body: chunk, phoneNumberId });
    messageIds.push(result.messageId);
  }
  return messageIds;
}

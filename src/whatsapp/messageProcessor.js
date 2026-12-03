import { config } from '../config/index.js';
import { upsertConversation } from '../memory/repositories/conversations.js';
import { insertInboundMessage } from '../memory/repositories/messages.js';
import { upsertUser } from '../memory/repositories/users.js';
import { assessInboundMedia } from './media.js';

function normalizeWaId(value) {
  if (!value) return null;
  const digits = String(value).replace(/[^\d]/g, '');
  return digits || null;
}

/** Best-effort text representation of an inbound message. */
export function extractMessageContent(message = {}) {
  if (message.kapso?.content) return message.kapso.content;

  switch (message.type) {
    case 'text':
      return message.text?.body ?? '';
    case 'image':
      return message.image?.caption ?? '[image]';
    case 'video':
      return message.video?.caption ?? '[video]';
    case 'document':
      return message.document?.caption ?? message.document?.filename ?? '[document]';
    case 'audio':
      return message.kapso?.transcript?.text ?? '[audio]';
    case 'location':
      return [message.location?.name, message.location?.address].filter(Boolean).join(' — ') || '[location]';
    case 'contacts':
      return '[contact card]';
    case 'reaction':
      return `[reaction ${message.reaction?.emoji ?? ''}]`;
    case 'interactive':
      return message.interactive?.button_reply?.title
        ?? message.interactive?.list_reply?.title
        ?? '[interactive reply]';
    default:
      return `[${message.type ?? 'unknown'} message]`;
  }
}

/** Extracts safe media metadata from a Kapso v2 payload without downloading it. */
function extractMediaMetadata(message = {}) {
  const type = message.type ?? 'unknown';
  const media = message.kapso?.media_data ?? {};
  const typed = message[type] ?? {};
  const rawSize = media.byte_size ?? typed.file_size ?? null;
  const byteSize = rawSize == null ? null : Number(rawSize);

  return {
    mediaFilename: media.filename ?? typed.filename ?? null,
    mediaContentType: media.content_type ?? typed.mime_type ?? null,
    mediaByteSize: Number.isFinite(byteSize) ? byteSize : null,
  };
}

/** Converts a Kapso v2 `whatsapp.message.received` payload into our shape. */
export function normalizeInbound(payload = {}) {
  const message = payload.message ?? {};
  const conversation = payload.conversation ?? {};
  const type = message.type ?? 'unknown';
  const media = extractMediaMetadata(message);

  return {
    waMessageId: message.id ?? null,
    type,
    content: extractMessageContent(message),
    mediaUrl: message.kapso?.media_url ?? message.kapso?.media_data?.url ?? null,
    ...media,
    media: assessInboundMedia({
      type,
      contentType: media.mediaContentType,
      byteSize: media.mediaByteSize,
    }),
    timestamp: message.timestamp ?? null,
    waId: normalizeWaId(conversation.phone_number ?? message.from),
    phoneNumberId:
      payload.phone_number_id ?? conversation.phone_number_id ?? config.kapso.phoneNumberId ?? null,
    waConversationId: conversation.id ?? null,
    contactName: conversation.kapso?.contact_name ?? null,
  };
}

/** Persists an inbound message (user, conversation, message). */
export function processIncomingMessage(payload) {
  const data = normalizeInbound(payload);

  if (!data.waId) {
    throw new Error('Inbound payload is missing the sender phone number');
  }

  const user = upsertUser({
    waId: data.waId,
    phoneNumberId: data.phoneNumberId,
    displayName: data.contactName,
  });

  const conversation = upsertConversation({
    userId: user.id,
    waConversationId: data.waConversationId,
  });

  const { inserted } = insertInboundMessage({
    userId: user.id,
    conversationId: conversation.id,
    waMessageId: data.waMessageId,
    type: data.type,
    content: data.content,
    mediaUrl: data.mediaUrl,
    mediaFilename: data.mediaFilename,
    mediaContentType: data.mediaContentType,
    mediaByteSize: data.mediaByteSize,
  });

  return {
    userId: user.id,
    conversationId: conversation.id,
    waId: data.waId,
    phoneNumberId: data.phoneNumberId,
    waMessageId: data.waMessageId,
    type: data.type,
    stored: inserted,
    media: data.media,
    preview: String(data.content ?? '').slice(0, 80),
  };
}

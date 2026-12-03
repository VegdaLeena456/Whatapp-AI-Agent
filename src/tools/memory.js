import {
  deleteMemory,
  listMemory,
  setMemory,
} from '../memory/repositories/userMemory.js';

const SENSITIVE =
  /(password|passcode|otp|one[- ]?time|card\s*(number|no)|cvv|pin\b|secret|api[_-]?key|token|bank|account\s*(number|no)|aadhaar|ssn|social security)/i;

function normalizeKey(value) {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '_');
}

export const rememberFactTool = {
  name: 'remember_fact',
  description:
    'Save a durable fact or preference about the user so you can recall it later. Do not save secrets, passwords, OTPs, or payment details.',
  parameters: {
    type: 'OBJECT',
    properties: {
      key: {
        type: 'STRING',
        description: 'Short label such as name, city, timezone, diet, or work',
      },
      value: { type: 'STRING', description: 'The fact to remember' },
    },
    required: ['key', 'value'],
  },
  validate(args) {
    const key = normalizeKey(args?.key);
    const value = String(args?.value ?? '').trim();

    if (!key || key.length > 50) return { ok: false, error: 'key is required (max 50 chars)' };
    if (!/^[a-z0-9_]+$/.test(key)) {
      return { ok: false, error: 'key may only contain letters, numbers, and underscores' };
    }
    if (!value || value.length > 300) {
      return { ok: false, error: 'value is required (max 300 chars)' };
    }
    if (SENSITIVE.test(`${key} ${value}`)) {
      return {
        ok: false,
        error:
          'Refusing to store sensitive information such as passwords, OTPs, PINs, or payment details',
      };
    }

    return { ok: true, value: { key, value } };
  },
  async execute({ key, value }, { userId }) {
    const row = setMemory({ userId, key, value });
    return { saved: true, key: row.key, value: row.value };
  },
};

export const listMemoryTool = {
  name: 'list_memory',
  description: 'List the facts you currently remember about the user.',
  parameters: { type: 'OBJECT', properties: {} },
  async execute(_args, { userId }) {
    const facts = listMemory(userId);
    return {
      count: facts.length,
      facts: facts.map((fact) => ({ key: fact.key, value: fact.value })),
    };
  },
};

export const forgetFactTool = {
  name: 'forget_fact',
  description: 'Delete a saved fact about the user. This action requires confirmation.',
  requiresConfirmation: true,
  parameters: {
    type: 'OBJECT',
    properties: {
      key: { type: 'STRING', description: 'The key of the fact to forget' },
    },
    required: ['key'],
  },
  validate(args) {
    const key = normalizeKey(args?.key);
    if (!key) return { ok: false, error: 'key is required' };
    return { ok: true, value: { key } };
  },
  summarize({ key }) {
    return `Forget the saved fact "${key}"`;
  },
  async execute({ key }, { userId }) {
    return { deleted: deleteMemory({ userId, key }), key };
  },
};

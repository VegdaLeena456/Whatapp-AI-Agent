import { GoogleGenAI } from '@google/genai';
import { config } from '../config/index.js';

let ai;

function getClient() {
  if (!ai) {
    if (!config.gemini.apiKey) throw new Error('GEMINI_API_KEY is not configured');
    ai = new GoogleGenAI({ apiKey: config.gemini.apiKey });
  }
  return ai;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Gemini request timed out after ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function isRetryable(error) {
  const status = Number(error?.status ?? error?.code);
  if ([429, 500, 502, 503, 504].includes(status)) return true;
  return /429|rate limit|overloaded|timed out|timeout|ECONNRESET|ETIMEDOUT|fetch failed/i.test(
    String(error?.message ?? '')
  );
}

/** Joins visible text parts, ignoring internal "thought" parts. */
export function extractText(response) {
  const parts = response?.candidates?.[0]?.content?.parts ?? [];
  const fromParts = parts
    .filter((part) => !part?.thought)
    .map((part) => part?.text ?? '')
    .join('')
    .trim();
  if (fromParts) return fromParts;
  if (typeof response?.text === 'string') return response.text.trim();
  return '';
}

/**
 * Calls Gemini and returns the raw response. Used by the agent loop so that
 * function calls can be inspected and answered.
 */
export async function generateContent({
  systemInstruction,
  contents,
  temperature = 0.7,
  maxOutputTokens = 1024,
  tools,
  timeoutMs = 30000,
  attempts = 3,
}) {
  if (!config.gemini.model) {
    throw new Error('GEMINI_MODEL is not configured. Run: npm run gemini:check');
  }

  const requestConfig = { systemInstruction, temperature, maxOutputTokens };
  if (Array.isArray(tools) && tools.length > 0) requestConfig.tools = tools;

  let lastError;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await withTimeout(
        getClient().models.generateContent({
          model: config.gemini.model,
          contents,
          config: requestConfig,
        }),
        timeoutMs
      );
    } catch (error) {
      lastError = error;
      if (attempt < attempts && isRetryable(error)) {
        await sleep(500 * attempt);
        continue;
      }
      throw error;
    }
  }

  throw lastError;
}

/**
 * Calls Gemini and returns the final text. `contents` must be
 * [{ role: 'user'|'model', parts: [{ text }] }].
 */
export async function generateReply({
  systemInstruction,
  contents,
  temperature = 0.7,
  maxOutputTokens = 1024,
  attempts = 3,
}) {
  const response = await generateContent({
    systemInstruction,
    contents,
    temperature,
    maxOutputTokens,
    attempts,
  });

  const text = extractText(response);
  if (!text) throw new Error('Gemini returned an empty response');

  return { text, model: config.gemini.model, usage: response.usageMetadata ?? null, response };
}

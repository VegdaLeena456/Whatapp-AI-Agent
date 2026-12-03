import { GoogleGenAI } from '@google/genai';
import { config, isUsable } from '../src/config/index.js';

const PREFERRED_MODELS = [
  'gemini-2.5-flash',
  'gemini-2.0-flash',
  'gemini-flash-latest',
  'gemini-2.5-pro',
];

function fail(message, code = 1) {
  console.error(`\n[gemini-check] ${message}\n`);
  process.exit(code);
}

function extractText(response) {
  if (typeof response?.text === 'string' && response.text.trim()) return response.text.trim();
  const parts = response?.candidates?.[0]?.content?.parts ?? [];
  return parts.map((part) => part?.text ?? '').join('').trim();
}

async function listAvailableModels(ai) {
  const names = [];
  try {
    const pager = await ai.models.list();
    for await (const model of pager) {
      const name = String(model.name || '').replace(/^models\//, '');
      if (!name) continue;
      const actions = model.supportedActions || model.supported_actions || [];
      if (actions.length === 0 || actions.includes('generateContent')) {
        names.push(name);
      }
    }
  } catch {
    // Listing can be unavailable for some keys; we fall back to preferred names.
  }
  return names;
}

async function main() {
  if (!isUsable(config.gemini.apiKey)) {
    fail(
      'GEMINI_API_KEY is missing or looks like a placeholder in .env.\n' +
        'Get a real key from https://aistudio.google.com/apikey and replace the value, then re-run:\n' +
        '  npm run gemini:check'
    );
  }

  const ai = new GoogleGenAI({ apiKey: config.gemini.apiKey });

  console.log('[gemini-check] Listing models available to this API key...');
  const available = await listAvailableModels(ai);
  if (available.length > 0) {
    const preview = available.slice(0, 12).join(', ');
    console.log(`[gemini-check] Found ${available.length} model(s). Examples: ${preview}`);
  } else {
    console.log('[gemini-check] Could not list models; will try preferred model names.');
  }

  const candidates = [];
  if (config.gemini.model) candidates.push(config.gemini.model);
  for (const name of PREFERRED_MODELS) {
    if (available.length === 0 || available.includes(name)) candidates.push(name);
  }
  for (const name of available.slice(0, 6)) candidates.push(name);
  if (candidates.length === 0) candidates.push('gemini-2.5-flash');

  const tried = [...new Set(candidates)];
  let lastError;

  for (const model of tried) {
    process.stdout.write(`[gemini-check] Trying model "${model}"... `);
    try {
      const response = await ai.models.generateContent({
        model,
        contents: 'Reply with exactly this text and nothing else: Gemini connection OK',
      });
      const text = extractText(response);
      console.log('OK');
      console.log('\n--- Gemini reply ---');
      console.log(text || '(empty response)');
      console.log('--------------------\n');

      if (!config.gemini.model) {
        console.log(`Success. Add this line to .env to lock the model:\n  GEMINI_MODEL=${model}\n`);
      }
      return;
    } catch (error) {
      lastError = error;
      console.log('failed');
      const message = String(error?.message || '');
      if (/API key not valid|API_KEY_INVALID/i.test(message)) {
        fail(
          'Gemini rejected the API key (API_KEY_INVALID).\n' +
            'Replace GEMINI_API_KEY in .env with a valid key from https://aistudio.google.com/apikey and retry.'
        );
      }
      if (/not found|unsupported|does not exist/i.test(message)) {
        continue;
      }
      // Auth/quota/network errors: stop early with details.
      fail(`Gemini request failed for model "${model}":\n${message}`);
    }
  }

  fail(`No working model found. Last error:\n${String(lastError?.message || lastError)}`);
}

main().catch((error) => fail(String(error?.message || error)));

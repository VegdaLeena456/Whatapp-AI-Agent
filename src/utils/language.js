const GUJARATI = /[\u0A80-\u0AFF]/;
const DEVANAGARI = /[\u0900-\u097F]/;

/**
 * Detects the script of a message so deterministic replies (confirmations,
 * rate limits) can match the user's language.
 */
export function detectLanguage(text) {
  const value = String(text ?? '');
  if (GUJARATI.test(value)) return 'gu';
  if (DEVANAGARI.test(value)) return 'hi';
  return 'en';
}

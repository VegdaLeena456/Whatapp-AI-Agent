import { extractText, generateContent } from '../agent/geminiService.js';
import { formatDateTime } from '../utils/datetime.js';
import { logger } from '../utils/logger.js';

const USER_AGENT = 'whatsapp-ai-agent/0.1 (web search fallback)';
const SEARCH_HEADERS = {
  'user-agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
  'accept-language': 'en-US,en;q=0.9',
};

const TIME_SENSITIVE =
  /\b(news|latest|today|tonight|tomorrow|yesterday|current|currently|now|recent|breaking|price|stock|weather|forecast|score|match|election|update|live|release|released|launch|launched|202\d)\b/i;
const ENCYCLOPEDIC =
  /^(?:who|what|where|when|why|how)\s+(?:is|are|was|were|do|does|did|can|could|should|would)\b|\b(?:history|biography|meaning|definition|overview|capital of|population of|about)\b/i;
const NEWS_INTENT =
  /\b(news|headlines?|breaking|latest|recent|updates?|current events|happening|going on)\b/i;
const NON_NEWS_LIVE =
  /\b(weather|forecast|temperature|stock|share price|price|rate|score|fixture|traffic|time in)\b/i;
const GENERIC_TECH_NEWS = /^(?:tech|technology|gadget|gadgets)$/i;

async function fetchWithTimeout(url, options = {}, timeoutMs = 12000, fetchImpl = fetch) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function shortError(error) {
  const status = error?.status ?? error?.code;
  if (status) return `HTTP ${status}`;
  return String(error?.message ?? error).slice(0, 160);
}

function decodeHtml(value) {
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  return String(value ?? '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(#x?[0-9a-f]+|[a-z][a-z0-9]+);/gi, (match, code) => {
      if (code[0] === '#') {
        const hex = code[1]?.toLowerCase() === 'x';
        const number = Number.parseInt(code.slice(hex ? 2 : 1), hex ? 16 : 10);
        return Number.isFinite(number) ? String.fromCodePoint(number) : match;
      }
      return named[code.toLowerCase()] ?? match;
    })
    .replace(/\s+/g, ' ')
    .trim();
}

export function decodeDuckDuckGoUrl(href) {
  const raw = decodeHtml(href);
  if (!raw) return null;

  let candidate = raw;
  if (candidate.startsWith('//')) candidate = `https:${candidate}`;
  else if (candidate.startsWith('/')) candidate = `https://duckduckgo.com${candidate}`;

  try {
    const url = new URL(candidate);
    if (/(^|\.)duckduckgo\.com$/i.test(url.hostname) && url.pathname === '/l/') {
      const target = url.searchParams.get('uddg');
      if (!target) return null;
      const parsed = new URL(target);
      return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.toString() : null;
    }
    if (url.protocol === 'http:' || url.protocol === 'https:') return url.toString();
  } catch {
    return null;
  }

  return null;
}

function collectAnchors(html, marker) {
  const anchors = [];
  const anchorRegex = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let match;
  while ((match = anchorRegex.exec(html))) {
    const attrs = match[1];
    if (!attrs.includes(marker)) continue;
    const href = /\bhref\s*=\s*["']([^"']*)["']/i.exec(attrs)?.[1] ?? '';
    anchors.push({ href, inner: match[2] });
  }
  return anchors;
}

export function parseDuckDuckGoHtml(html) {
  const results = [];
  const blockRegex =
    /<div[^>]*class="[^"]*\bresult\b[^"]*"[^>]*>([\s\S]*?)(?=<div[^>]*class="[^"]*\bresult\b[^"]*"|$)/gi;
  let block;
  while ((block = blockRegex.exec(html))) {
    const body = block[1];
    const titleAnchor = collectAnchors(body, 'result__a')[0];
    if (!titleAnchor) continue;

    const title = decodeHtml(titleAnchor.inner);
    const url = decodeDuckDuckGoUrl(titleAnchor.href);
    if (!title || !url) continue;

    const snippetAnchor = collectAnchors(body, 'result__snippet')[0];
    results.push({
      title,
      url,
      snippet: snippetAnchor ? decodeHtml(snippetAnchor.inner) : '',
    });
  }

  if (results.length > 0) return results;

  const titles = collectAnchors(html, 'result__a');
  const snippets = collectAnchors(html, 'result__snippet');
  for (let index = 0; index < titles.length; index += 1) {
    const title = decodeHtml(titles[index].inner);
    const url = decodeDuckDuckGoUrl(titles[index].href);
    if (!title || !url) continue;
    results.push({
      title,
      url,
      snippet: snippets[index] ? decodeHtml(snippets[index].inner) : '',
    });
  }

  return results;
}

export function looksEncyclopedic(query) {
  const text = String(query ?? '').trim();
  if (!text) return false;
  if (TIME_SENSITIVE.test(text)) return false;
  return ENCYCLOPEDIC.test(text) || text.split(/\s+/).length <= 4;
}

export function looksLikeNews(query) {
  const text = String(query ?? '').trim();
  if (!text || NON_NEWS_LIVE.test(text)) return false;
  return NEWS_INTENT.test(text);
}

export function normalizeNewsQuery(query) {
  const cleaned = String(query ?? '')
    .replace(/^(?:what'?s|what is|tell me|show me|give me)\s+/i, '')
    .replace(
      /\b(?:latest|recent|today'?s?|tonight|current|breaking|news|headlines?|updates?)\b/gi,
      ' '
    )
    .replace(/^(?:the|a|an)\s+/i, '')
    .replace(/[?？!]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || String(query ?? '').trim();
}

function cleanNewsTitle(title, source) {
  const suffix = source ? ` - ${source}` : '';
  return suffix && title.endsWith(suffix) ? title.slice(0, -suffix.length).trim() : title;
}

function pickXmlTag(body, tag) {
  const pattern = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i');
  return decodeHtml(pattern.exec(body)?.[1] ?? '');
}

export function parseGoogleNewsRss(xml) {
  const items = [];
  const itemRegex = /<item>([\s\S]*?)<\/item>/gi;
  let match;
  while ((match = itemRegex.exec(xml))) {
    const body = match[1];
    const title = pickXmlTag(body, 'title');
    const link = pickXmlTag(body, 'link');
    const source = pickXmlTag(body, 'source');
    const rawDate = pickXmlTag(body, 'pubDate');
    if (!title || !link) continue;

    const published = new Date(rawDate);
    items.push({
      title: cleanNewsTitle(title, source),
      link,
      source,
      publishedAt: Number.isNaN(published.getTime()) ? null : published.toISOString(),
    });
  }
  return items;
}

export async function searchWithGoogleNews(
  query,
  { fetchImpl = fetch, timeoutMs = 12000 } = {}
) {
  const newsQuery = normalizeNewsQuery(query);
  const genericTech = GENERIC_TECH_NEWS.test(newsQuery);
  const url = genericTech
    ? new URL('https://news.google.com/rss/headlines/section/topic/TECHNOLOGY')
    : new URL('https://news.google.com/rss/search');

  if (!genericTech) url.searchParams.set('q', newsQuery);
  url.searchParams.set('hl', 'en-US');
  url.searchParams.set('gl', 'US');
  url.searchParams.set('ceid', 'US:en');

  const response = await fetchWithTimeout(
    url,
    { headers: SEARCH_HEADERS },
    timeoutMs,
    fetchImpl
  );
  if (!response.ok) throw new Error(`Google News returned HTTP ${response.status}`);

  const xml = await response.text();
  const seen = new Set();
  const items = parseGoogleNewsRss(xml)
    .filter((item) => {
      if (seen.has(item.link)) return false;
      seen.add(item.link);
      return true;
    })
    .sort((left, right) => {
      const leftTime = left.publishedAt ? Date.parse(left.publishedAt) : 0;
      const rightTime = right.publishedAt ? Date.parse(right.publishedAt) : 0;
      return rightTime - leftTime;
    })
    .slice(0, 6);

  if (items.length === 0) throw new Error('Google News returned no headlines');

  const answer = [
    'Latest news headlines:',
    ...items.map((item) => {
      const source = item.source ? ` (${item.source})` : '';
      const when = item.publishedAt ? ` — ${formatDateTime(item.publishedAt)}` : '';
      return `- ${item.title}${source}${when}`;
    }),
  ].join('\n');

  return {
    provider: 'google-news',
    answer,
    sources: items.map((item) => ({
      title: item.source ? `${item.source}: ${item.title}` : item.title,
      url: item.link,
    })),
    searchQueries: [newsQuery],
  };
}

async function searchWithGemini(query) {
  const response = await generateContent({
    systemInstruction:
      'You are a careful web research assistant. Answer the query using Google Search results. Be factual and concise. Prefer recent, authoritative sources. If sources disagree, say so briefly.',
    contents: [{ role: 'user', parts: [{ text: query }] }],
    tools: [{ googleSearch: {} }],
    temperature: 0.2,
    maxOutputTokens: 700,
    timeoutMs: 30000,
    attempts: 1,
  });

  const answer = extractText(response);
  if (!answer) throw new Error('Gemini search returned no answer');

  const metadata = response?.candidates?.[0]?.groundingMetadata ?? {};
  const sources = (metadata.groundingChunks ?? [])
    .map((chunk) => chunk?.web)
    .filter((web) => web?.uri)
    .map((web) => ({ title: web.title ?? web.uri, url: web.uri }));

  return {
    provider: 'gemini',
    answer,
    sources: dedupeSources(sources).slice(0, 5),
    searchQueries: metadata.webSearchQueries ?? [],
  };
}

function dedupeSources(sources) {
  const seen = new Set();
  return sources.filter((source) => {
    if (!source?.url || seen.has(source.url)) return false;
    seen.add(source.url);
    return true;
  });
}

export async function searchWithDuckDuckGoHtml(
  query,
  { fetchImpl = fetch, timeoutMs = 12000 } = {}
) {
  const url = new URL('https://html.duckduckgo.com/html/');
  url.searchParams.set('q', query);

  const response = await fetchWithTimeout(
    url,
    { headers: SEARCH_HEADERS },
    timeoutMs,
    fetchImpl
  );
  if (!response.ok) throw new Error(`DuckDuckGo returned HTTP ${response.status}`);

  const html = await response.text();
  const results = parseDuckDuckGoHtml(html).slice(0, 5);
  if (results.length === 0) throw new Error('DuckDuckGo returned no web results');

  const answer = [
    'Top web results:',
    ...results.map((result) =>
      `- ${result.title}${result.snippet ? `: ${result.snippet}` : ''}`
    ),
  ].join('\n');

  return {
    provider: 'duckduckgo',
    answer,
    sources: results.map((result) => ({ title: result.title, url: result.url })),
    searchQueries: [query],
  };
}

function flattenRelatedTopics(topics, output = []) {
  for (const topic of topics ?? []) {
    if (Array.isArray(topic?.Topics)) {
      flattenRelatedTopics(topic.Topics, output);
    } else if (topic?.Text) {
      output.push({ text: String(topic.Text), url: topic.FirstURL ?? null });
    }
    if (output.length >= 4) break;
  }
  return output;
}

async function searchWithDuckDuckGoInstant(query) {
  const url = new URL('https://api.duckduckgo.com/');
  url.searchParams.set('q', query);
  url.searchParams.set('format', 'json');
  url.searchParams.set('no_html', '1');

  const response = await fetchWithTimeout(url, { headers: { 'user-agent': USER_AGENT } });
  if (!response.ok) throw new Error(`DuckDuckGo returned HTTP ${response.status}`);

  const data = await response.json();
  const related = flattenRelatedTopics(data.RelatedTopics);
  const strongAnswer = String(data.Answer || data.AbstractText || '').trim();

  const parts = [];
  if (strongAnswer) parts.push(strongAnswer);
  for (const item of related) {
    parts.push(`${item.text}${item.url ? ` (${item.url})` : ''}`);
  }

  const answer = parts.join('\n\n').trim();
  if (!answer) throw new Error('DuckDuckGo returned no usable answer');

  const sources = [];
  if (data.AbstractURL) {
    sources.push({ title: data.AbstractSource || data.AbstractURL, url: data.AbstractURL });
  }
  for (const item of related) {
    if (item.url) sources.push({ title: item.text.slice(0, 90), url: item.url });
  }

  return {
    provider: 'duckduckgo-instant',
    answer,
    sources: dedupeSources(sources).slice(0, 5),
    searchQueries: [query],
    weak: !strongAnswer,
  };
}

function normalizeWikipediaQuery(query) {
  const cleaned = String(query)
    .replace(/[?？]+$/g, '')
    .replace(
      /^(?:what|who|where|when|why|how)\s+(?:is|are|was|were|do|does|did|can|could|should|would)\s+/i,
      ''
    )
    .replace(/^tell me (?:about|more about)\s+/i, '')
    .replace(/^(?:the|a|an)\s+/i, '')
    .trim();
  return cleaned || String(query).replace(/[?？]+$/g, '').trim();
}

async function searchWithWikipedia(query) {
  const searchQuery = normalizeWikipediaQuery(query);
  const searchUrl = new URL('https://en.wikipedia.org/w/api.php');
  searchUrl.searchParams.set('action', 'query');
  searchUrl.searchParams.set('list', 'search');
  searchUrl.searchParams.set('srsearch', searchQuery);
  searchUrl.searchParams.set('format', 'json');
  searchUrl.searchParams.set('srlimit', '3');

  const searchResponse = await fetchWithTimeout(searchUrl, {
    headers: { 'user-agent': USER_AGENT },
  });
  if (!searchResponse.ok) throw new Error(`Wikipedia search returned HTTP ${searchResponse.status}`);

  const searchData = await searchResponse.json();
  const results = searchData?.query?.search ?? [];
  if (results.length === 0) throw new Error('Wikipedia found no results');

  for (const result of results) {
    const title = result.title;
    const summaryUrl = `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title)}`;
    const summaryResponse = await fetchWithTimeout(summaryUrl, {
      headers: { 'user-agent': USER_AGENT },
    });
    if (!summaryResponse.ok) continue;

    const summary = await summaryResponse.json();
    const extract = String(summary.extract ?? '').trim();
    if (!extract) continue;

    const pageUrl =
      summary.content_urls?.desktop?.page ??
      `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}`;

    return {
      provider: 'wikipedia',
      answer: `${extract}\n\nSource: Wikipedia — ${title}`,
      sources: [{ title, url: pageUrl }],
      searchQueries: [query],
      note: 'Full web search was unavailable, so this uses Wikipedia.',
    };
  }

  throw new Error('Wikipedia returned no usable summary');
}

export const webSearchTool = {
  name: 'web_search',
  description:
    'Search the web for current or factual information. Use when the answer may be recent, location-specific, or beyond your knowledge. Returns a short answer and source links.',
  parameters: {
    type: 'OBJECT',
    properties: {
      query: { type: 'STRING', description: 'The search query or question to research' },
    },
    required: ['query'],
  },
  validate(args) {
    const query = String(args?.query ?? '').trim();
    if (!query) return { ok: false, error: 'query is required' };
    if (query.length > 300) return { ok: false, error: 'query is too long (max 300 characters)' };
    return { ok: true, value: { query } };
  },
  async execute({ query }) {
    let geminiError = null;
    try {
      return await searchWithGemini(query);
    } catch (error) {
      geminiError = shortError(error);
      logger.warn('Gemini web search failed', { reason: geminiError });
    }

    const note =
      geminiError === 'HTTP 429'
        ? 'Gemini grounded search is unavailable on the current API plan, so this uses a web fallback.'
        : 'Gemini grounded search is unavailable, so this uses a web fallback.';

    if (looksLikeNews(query)) {
      try {
        const news = await searchWithGoogleNews(query);
        return { ...news, note };
      } catch (error) {
        logger.warn('Google News search failed', { reason: shortError(error) });
      }
    }

    try {
      const ddg = await searchWithDuckDuckGoHtml(query);
      return { ...ddg, note };
    } catch (error) {
      logger.warn('DuckDuckGo web search failed', { reason: shortError(error) });
    }

    if (looksEncyclopedic(query)) {
      try {
        const wiki = await searchWithWikipedia(query);
        return { ...wiki, note };
      } catch (error) {
        logger.warn('Wikipedia search failed', { reason: shortError(error) });
      }
    }

    try {
      const instant = await searchWithDuckDuckGoInstant(query);
      if (!instant.weak) {
        return { ...instant, weak: undefined, note };
      }
    } catch (error) {
      logger.warn('DuckDuckGo instant answers failed', { reason: shortError(error) });
    }

    throw new Error(
      looksEncyclopedic(query)
        ? 'Web search is unavailable right now. Please try again later.'
        : 'I could not find reliable current web results. Please try again later.'
    );
  },
};

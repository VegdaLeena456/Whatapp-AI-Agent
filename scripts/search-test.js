process.env.LOG_LEVEL = 'error';

let failures = 0;

function check(name, condition, detail = '') {
  if (condition) {
    console.log(`  PASS  ${name}`);
  } else {
    failures += 1;
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

const FIXTURE = `
<div class="result results_links results_links_deep web-result ">
  <div class="links_main links_deep result__body">
    <h2 class="result__title">
      <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fwww.reuters.com%2Ftechnology%2F&amp;rut=abc">Tech News | Today&#x27;s Latest Technology News | Reuters</a>
    </h2>
    <a class="result__snippet" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fwww.reuters.com%2Ftechnology%2F">Find <b>latest</b> technology news &amp; analysis.</a>
  </div>
</div>
<div class="result results_links results_links_deep web-result ">
  <div class="links_main links_deep result__body">
    <h2 class="result__title">
      <a rel="nofollow" class="result__a" href="https://techcrunch.com/">TechCrunch</a>
    </h2>
    <a class="result__snippet" href="https://techcrunch.com/">Startup and technology news.</a>
  </div>
</div>
`;

const NEWS_FIXTURE = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel>
  <title>"technology" - Google News</title>
  <item>
    <title>Tech headline one - BBC</title>
    <link>https://news.google.com/rss/articles/abc?oc=5</link>
    <pubDate>Wed, 02 Dec 2026 00:49:42 GMT</pubDate>
    <source url="https://www.bbc.com">BBC</source>
  </item>
  <item>
    <title>Older headline &amp; more</title>
    <link>https://news.google.com/rss/articles/def?oc=5</link>
    <pubDate>Tue, 01 Dec 2026 10:10:21 GMT</pubDate>
    <source url="https://www.reuters.com">Reuters</source>
  </item>
</channel></rss>`;

async function main() {
  const {
    decodeDuckDuckGoUrl,
    looksEncyclopedic,
    looksLikeNews,
    normalizeNewsQuery,
    parseDuckDuckGoHtml,
    parseGoogleNewsRss,
    searchWithDuckDuckGoHtml,
    searchWithGoogleNews,
  } = await import('../src/tools/webSearch.js');

  console.log('\nDuckDuckGo HTML parsing');
  const parsed = parseDuckDuckGoHtml(FIXTURE);
  check('two results are parsed', parsed.length === 2, String(parsed.length));
  check('redirect URL is unwrapped', parsed[0]?.url === 'https://www.reuters.com/technology/');
  check('direct URL is preserved', parsed[1]?.url === 'https://techcrunch.com/');
  check(
    'titles are decoded',
    parsed[0]?.title === "Tech News | Today's Latest Technology News | Reuters",
    parsed[0]?.title
  );
  check(
    'snippets are cleaned',
    parsed[0]?.snippet === 'Find latest technology news & analysis.',
    parsed[0]?.snippet
  );
  check('empty HTML returns no results', parseDuckDuckGoHtml('<html></html>').length === 0);

  console.log('\nURL safety');
  check('direct link is accepted', decodeDuckDuckGoUrl('https://example.com/a?b=1') === 'https://example.com/a?b=1');
  check('javascript URL is rejected', decodeDuckDuckGoUrl('javascript:alert(1)') === null);
  check('invalid redirect is rejected', decodeDuckDuckGoUrl('//duckduckgo.com/l/?uddg=not-a-url') === null);

  console.log('\nQuery intent');
  check('who-is query is encyclopedic', looksEncyclopedic('Who is Ada Lovelace?'));
  check('capital query is encyclopedic', looksEncyclopedic('what is the capital of France?'));
  check('history query is encyclopedic', looksEncyclopedic('history of the printing press'));
  check('short topic is encyclopedic', looksEncyclopedic('Vox'));
  check('news query is not encyclopedic', !looksEncyclopedic('latest technology news today'));
  check('price query is not encyclopedic', !looksEncyclopedic('bitcoin price'));
  check('weather query is not encyclopedic', !looksEncyclopedic('weather in Mumbai'));
  check('year query is not encyclopedic', !looksEncyclopedic('best phones 2026'));

  console.log('\nNews intent');
  check('tech news query is news', looksLikeNews("What's the latest news tech news"));
  check('latest topic query is news', looksLikeNews('latest technology'));
  check('price query is not news', !looksLikeNews('latest iPhone price'));
  check('weather query is not news', !looksLikeNews('weather today'));
  check('biography query is not news', !looksLikeNews('Who is Ada Lovelace?'));
  check(
    'news query is normalized',
    normalizeNewsQuery("What's the latest news tech news") === 'tech',
    normalizeNewsQuery("What's the latest news tech news")
  );
  check(
    'news noise is removed',
    normalizeNewsQuery('latest technology news today') === 'technology',
    normalizeNewsQuery('latest technology news today')
  );

  console.log('\nGoogle News RSS');
  const newsItems = parseGoogleNewsRss(NEWS_FIXTURE);
  check('two headlines are parsed', newsItems.length === 2, String(newsItems.length));
  check('source suffix is removed', newsItems[0]?.title === 'Tech headline one');
  check('source is captured', newsItems[0]?.source === 'BBC');
  check('published date is parsed', Boolean(newsItems[0]?.publishedAt));
  check('entities are decoded', newsItems[1]?.title === 'Older headline & more');

  let requestedUrl = '';
  const captureFetch = async (url) => {
    requestedUrl = String(url);
    return new Response(NEWS_FIXTURE, { status: 200 });
  };

  const newsResult = await searchWithGoogleNews('latest tech news', { fetchImpl: captureFetch });
  check('news provider is google-news', newsResult.provider === 'google-news');
  check('news answer lists headlines', newsResult.answer.includes('Latest news headlines:'));
  check('news sources are returned', newsResult.sources.length === 2);
  check('news sources include the outlet', newsResult.sources[0].title.startsWith('BBC:'));
  check(
    'generic tech uses the topic feed',
    requestedUrl.includes('/headlines/section/topic/TECHNOLOGY') && !requestedUrl.includes('q=')
  );

  await searchWithGoogleNews('OpenAI news', { fetchImpl: captureFetch });
  check(
    'specific news uses the search feed',
    requestedUrl.includes('/rss/search') && requestedUrl.includes('q=OpenAI')
  );

  try {
    await searchWithGoogleNews('nothing', {
      fetchImpl: async () => new Response('<rss><channel></channel></rss>', { status: 200 }),
    });
    check('empty news feed is rejected', false);
  } catch (error) {
    check('empty news feed is rejected', /no headlines/.test(error.message));
  }

  try {
    await searchWithGoogleNews('blocked', {
      fetchImpl: async () => new Response('', { status: 503 }),
    });
    check('news HTTP error is raised', false);
  } catch (error) {
    check('news HTTP error is raised', /HTTP 503/.test(error.message));
  }

  console.log('\nHTML search');
  const fakeFetch = async () => new Response(FIXTURE, { status: 200 });
  const result = await searchWithDuckDuckGoHtml('technology news', { fetchImpl: fakeFetch });
  check('provider is duckduckgo', result.provider === 'duckduckgo');
  check('answer lists results', result.answer.includes('Top web results:'));
  check('sources are returned', result.sources.length === 2);
  check('source links are usable', result.sources[0].url === 'https://www.reuters.com/technology/');

  try {
    await searchWithDuckDuckGoHtml('nothing', {
      fetchImpl: async () => new Response('<html></html>', { status: 200 }),
    });
    check('no-results error is raised', false);
  } catch (error) {
    check('no-results error is raised', /no web results/.test(error.message));
  }

  try {
    await searchWithDuckDuckGoHtml('blocked', {
      fetchImpl: async () => new Response('', { status: 503 }),
    });
    check('HTTP error is raised', false);
  } catch (error) {
    check('HTTP error is raised', /HTTP 503/.test(error.message));
  }

  console.log(`\n${failures === 0 ? 'All search checks passed.' : `${failures} search check(s) failed.`}`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

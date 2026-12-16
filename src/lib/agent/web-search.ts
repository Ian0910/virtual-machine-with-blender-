export interface WebSearchResultItem {
  title: string;
  url: string;
  snippet: string;
  source: 'tavily' | 'serper' | 'duckduckgo' | 'wikipedia';
}

function stripHtmlTags(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function decodeDdgUrl(rawHref: string): string {
  try {
    const parsed = new URL(rawHref, 'https://html.duckduckgo.com');
    const uddg = parsed.searchParams.get('uddg');
    if (uddg) return decodeURIComponent(uddg);
    return parsed.toString();
  } catch {
    return rawHref;
  }
}

async function searchWithTavily(
  query: string,
  maxResults: number,
  apiKey: string
): Promise<WebSearchResultItem[]> {
  const res = await fetch('https://api.tavily.com/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      api_key: apiKey,
      query,
      max_results: maxResults,
      search_depth: 'basic',
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Tavily HTTP ${res.status}`);
  const data = (await res.json()) as {
    results?: Array<{ title?: string; url?: string; content?: string }>;
  };
  return (data.results || []).slice(0, maxResults).map((r) => ({
    title: r.title || '',
    url: r.url || '',
    snippet: (r.content || '').slice(0, 400),
    source: 'tavily' as const,
  }));
}

async function searchWithSerper(
  query: string,
  maxResults: number,
  apiKey: string
): Promise<WebSearchResultItem[]> {
  const res = await fetch('https://google.serper.dev/search', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-API-KEY': apiKey,
    },
    body: JSON.stringify({ q: query, num: maxResults }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Serper HTTP ${res.status}`);
  const data = (await res.json()) as {
    organic?: Array<{ title?: string; link?: string; snippet?: string }>;
  };
  return (data.organic || []).slice(0, maxResults).map((r) => ({
    title: r.title || '',
    url: r.link || '',
    snippet: (r.snippet || '').slice(0, 400),
    source: 'serper' as const,
  }));
}

async function searchWithDuckDuckGo(
  query: string,
  maxResults: number
): Promise<WebSearchResultItem[]> {
  const res = await fetch(
    `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`,
    {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      },
      signal: AbortSignal.timeout(15_000),
    }
  );
  if (!res.ok) throw new Error(`DuckDuckGo HTTP ${res.status}`);
  const html = await res.text();

  const results: WebSearchResultItem[] = [];
  const blockRegex =
    /<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?(?:<a[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>|<div[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/div>)/gi;

  let match: RegExpExecArray | null;
  while ((match = blockRegex.exec(html)) !== null && results.length < maxResults) {
    const url = decodeDdgUrl(match[1]);
    const title = stripHtmlTags(match[2]);
    const snippet = stripHtmlTags(match[3] || match[4] || '');
    if (title && url) {
      results.push({ title, url, snippet, source: 'duckduckgo' });
    }
  }
  return results;
}

async function searchWithWikipedia(
  query: string,
  maxResults: number
): Promise<WebSearchResultItem[]> {
  const isCjk = /[\u4e00-\u9fff]/.test(query);
  const lang = isCjk ? 'zh' : 'en';
  const apiUrl = `https://${lang}.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(
    query
  )}&srlimit=${maxResults}&format=json`;
  const res = await fetch(apiUrl, {
    headers: { 'User-Agent': 'CreativeVMStudio/0.2' },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Wikipedia HTTP ${res.status}`);
  const data = (await res.json()) as {
    query?: {
      search?: Array<{ title: string; snippet: string; pageid: number }>;
    };
  };
  return (data.query?.search || []).slice(0, maxResults).map((item) => ({
    title: item.title,
    url: `https://${lang}.wikipedia.org/?curid=${item.pageid}`,
    snippet: stripHtmlTags(item.snippet),
    source: 'wikipedia' as const,
  }));
}

export async function performWebSearch(
  query: string,
  maxResults = 6
): Promise<WebSearchResultItem[]> {
  const limit = Math.max(1, Math.min(maxResults, 10));
  const tavilyKey = process.env.TAVILY_API_KEY?.trim();
  const serperKey = process.env.SERPER_API_KEY?.trim();

  if (tavilyKey) {
    try {
      const items = await searchWithTavily(query, limit, tavilyKey);
      if (items.length > 0) return items;
    } catch {
      // fall through
    }
  }

  if (serperKey) {
    try {
      const items = await searchWithSerper(query, limit, serperKey);
      if (items.length > 0) return items;
    } catch {
      // fall through
    }
  }

  try {
    const ddg = await searchWithDuckDuckGo(query, limit);
    if (ddg.length > 0) return ddg;
  } catch {
    // fall through
  }

  return await searchWithWikipedia(query, limit);
}

export async function fetchWebText(url: string, maxChars = 16_000): Promise<{
  url: string;
  contentType: string;
  text: string;
}> {
  const parsed = new URL(url);
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error('Only http:// and https:// URLs are allowed.');
  }
  const res = await fetch(parsed.toString(), {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
    },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} fetching ${url}`);
  }
  const contentType = res.headers.get('content-type') || 'text/plain';
  const raw = await res.text();
  const cleaned = contentType.includes('html') ? stripHtmlTags(raw) : raw;
  return {
    url: parsed.toString(),
    contentType,
    text: cleaned.slice(0, maxChars),
  };
}

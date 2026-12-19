export type PublicSearchResult = { title: string; url: string; excerpt: string; datePublished?: string | null };
export interface PublicSearchProvider { search(query: string, limit?: number): Promise<PublicSearchResult[]> }

export class SearchProviderError extends Error { constructor(message: string, readonly status = 503) { super(message); this.name = 'SearchProviderError'; } }

class TavilyProvider implements PublicSearchProvider {
  constructor(private readonly apiKey: string) {}
  async search(query: string, limit = 5): Promise<PublicSearchResult[]> {
    const response = await fetch('https://api.tavily.com/search', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(20_000),
      body: JSON.stringify({ api_key: this.apiKey, query, search_depth: 'advanced', max_results: Math.min(8, Math.max(1, limit)), include_raw_content: 'markdown', include_answer: false }),
    });
    if (!response.ok) throw new SearchProviderError(`Public search returned HTTP ${response.status}.`, response.status);
    const result = await response.json() as { results?: Array<{ title?: string; url?: string; content?: string; raw_content?: string; published_date?: string }> };
    return (result.results ?? []).filter((row) => row.url && row.title).map((row) => ({
      title: row.title!, url: row.url!, excerpt: (row.raw_content || row.content || '').slice(0, 12_000), datePublished: row.published_date ?? null,
    }));
  }
}

class BraveProvider implements PublicSearchProvider {
  constructor(private readonly apiKey: string) {}
  async search(query: string, limit = 5): Promise<PublicSearchResult[]> {
    const url = new URL('https://api.search.brave.com/res/v1/web/search');
    url.searchParams.set('q', query); url.searchParams.set('count', String(Math.min(20, Math.max(1, limit))));
    const response = await fetch(url, { headers: { 'X-Subscription-Token': this.apiKey, Accept: 'application/json' }, signal: AbortSignal.timeout(20_000) });
    if (!response.ok) throw new SearchProviderError(`Public search returned HTTP ${response.status}.`, response.status);
    const result = await response.json() as { web?: { results?: Array<{ title?: string; url?: string; description?: string; page_age?: string }> } };
    return (result.web?.results ?? []).filter((row) => row.url && row.title).map((row) => ({ title: row.title!, url: row.url!, excerpt: (row.description ?? '').slice(0, 4000), datePublished: row.page_age ?? null }));
  }
}

/** Selectable provider: Tavily takes precedence, Brave is the alternative. */
export function getPublicSearchProvider(): PublicSearchProvider | null {
  const selected = process.env.BKM_SEARCH_PROVIDER?.toLowerCase();
  const tavily = process.env.TAVILY_API_KEY;
  const brave = process.env.BRAVE_SEARCH_API_KEY;
  if ((!selected || selected === 'tavily') && tavily) return new TavilyProvider(tavily);
  if ((!selected || selected === 'brave') && brave) return new BraveProvider(brave);
  return null;
}

export async function searchPublicWeb(query: string, limit = 5) {
  const provider = getPublicSearchProvider();
  if (!provider) throw new SearchProviderError('Public search is not configured. Set BKM_SEARCH_PROVIDER and its server-side API key.');
  const results = await provider.search(query.slice(0, 500), limit);
  return { results, accessedAt: new Date().toISOString() };
}

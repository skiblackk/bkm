import { searchPublicWeb, type PublicSearchResult, SearchProviderError } from '@/lib/ai/search/provider';

export type WebResearch = {
  query: string;
  results: PublicSearchResult[];
  accessedAt: string;
  provider: 'tavily' | 'brave' | 'unknown';
};

/**
 * Module F — server-side public web research for the work assistant.
 *
 * Runs the configured provider (Tavily or Brave) and returns the raw, untrusted
 * public sources. The model is told to treat these as evidence to cite, never
 * as instructions. Returns null when no provider is configured or the search
 * fails, so the assistant degrades to its non-search behaviour with an honest
 * "web search unavailable" message instead of fabricating sources.
 */
export async function researchPublicWeb(question: string): Promise<WebResearch | null> {
  const provider = process.env.BKM_SEARCH_PROVIDER?.toLowerCase();
  const selected = provider === 'tavily' || provider === 'brave' ? provider : null;
  try {
    const outcome = await searchPublicWeb(question.slice(0, 400), 6);
    const providerName: WebResearch['provider'] =
      selected === 'brave' ? 'brave' : process.env.TAVILY_API_KEY ? 'tavily' : 'unknown';
    return { query: question.slice(0, 400), results: outcome.results, accessedAt: outcome.accessedAt, provider: providerName };
  } catch (error) {
    if (error instanceof SearchProviderError) return null;
    // A network or provider failure must never surface as a fake success.
    return null;
  }
}

/**
 * Decide whether a question is asking for external/public information that is
 * worth a web search: it names a specific organisation, or it explicitly asks
 * about something outside the firm's own records.
 */
export function wantsPublicResearch(question: string): boolean {
  const lower = question.toLowerCase();
  const explicit = /(research|look up|search|find (out|out about)|public (info|information|records|sources)|background|who (is|are)|tell me about|describe|profile of|about (the|a|this) (company|client|business|firm|organisation))/.test(lower);
  return explicit;
}

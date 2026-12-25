import type { SourceJob } from "../types.ts";
import { SourceError } from "../types.ts";
import { httpsUrl } from "./boards.ts";
import { tidy } from "./html.ts";
import type { Http } from "./http.ts";

const MAX_RESULTS = 8;
const SNIPPET_CHARS = 300;

/** Job sites that WhichDoor does not read automatically, and social media. */
const EXCLUDED_DOMAINS = [
  "linkedin.com", "naukri.com", "indeed.com", "internshala.com", "glassdoor.com", "glassdoor.co.in",
  "instagram.com", "facebook.com", "fb.com", "x.com", "twitter.com", "youtube.com", "youtu.be",
  "tiktok.com", "pinterest.com", "reddit.com", "telegram.org", "telegram.me", "t.me",
];
/** Big sites have many national addresses, such as indeed.co.in, so these match on the name alone. */
const EXCLUDED_NAMES = /(?:^|\.)(?:linkedin|naukri|indeed|internshala|glassdoor|instagram|facebook|twitter|youtube|tiktok|pinterest|reddit|telegram)\./;

export interface WebKeys { tavilyKey?: string; serperKey?: string }
interface Found { title?: string; url?: string; text?: string }

export async function searchWeb(
  http: Http,
  { tavilyKey, serperKey }: WebKeys,
  query: string,
  signal: AbortSignal,
): Promise<{ provider: "tavily" | "serper"; jobs: SourceJob[] }> {
  let tavilyError: SourceError | undefined;
  if (tavilyKey) {
    try {
      return { provider: "tavily", jobs: toJobs(await tavilySearch(http, tavilyKey, query, signal), query) };
    } catch (error) {
      if (!(error instanceof SourceError)) throw error;
      tavilyError = error;
    }
  }
  if (!serperKey) throw tavilyError ?? new SourceError("bad_key", "No web search key is set.");
  try {
    return { provider: "serper", jobs: toJobs(await serperSearch(http, serperKey, query, signal), query) };
  } catch (error) {
    // Tavily is the main service, so its problem is the one worth reporting.
    throw error instanceof SourceError && tavilyError ? tavilyError : error;
  }
}

export async function readWebPage(http: Http, { tavilyKey }: WebKeys, url: string, signal: AbortSignal): Promise<string> {
  if (!tavilyKey) throw new SourceError("cannot_read_page", "Reading web pages needs a Tavily key.");
  const { results = [] } = await http.postJson<{ results?: { raw_content?: string }[] }>(
    "https://api.tavily.com/extract", { urls: [url] }, tavilyHeaders(tavilyKey), signal);
  const text = markdownToText(results[0]?.raw_content ?? "");
  if (!text) throw new SourceError("cannot_read_page", "This web page could not be read.");
  return text;
}

async function tavilySearch(http: Http, key: string, query: string, signal: AbortSignal): Promise<Found[]> {
  const body = { query, max_results: MAX_RESULTS, exclude_domains: EXCLUDED_DOMAINS };
  const { results = [] } = await http.postJson<{ results?: { url: string; title: string; content: string }[] }>(
    "https://api.tavily.com/search", body, tavilyHeaders(key), signal);
  return results.map(({ title, url, content }) => ({ title, url, text: content }));
}

const tavilyHeaders = (key: string) => ({ Authorization: `Bearer ${key}` });

async function serperSearch(http: Http, key: string, query: string, signal: AbortSignal): Promise<Found[]> {
  const { organic = [] } = await http.postJson<{ organic?: { title: string; link: string; snippet?: string }[] }>(
    "https://google.serper.dev/search", { q: query, gl: "in", num: 10 }, { "X-API-KEY": key }, signal);
  return organic.map(({ title, link, snippet }) => ({ title, url: link, text: snippet }));
}

function toJobs(found: Found[], query: string): SourceJob[] {
  return found
    .filter((item): item is Found & { title: string; url: string } => Boolean(item.title && httpsUrl(item.url) && !isExcluded(item.url!)))
    .slice(0, MAX_RESULTS)
    .map(({ title, url, text = "" }) => ({
      title: title.trim(),
      company: companyFromTitle(title, query),
      location: "",
      url,
      source: "web",
      snippet: tidy(text).replace(/\s+/g, " ").slice(0, SNIPPET_CHARS),
    }));
}

/** Checked here as well as in the request, because Serper has no such option. */
function isExcluded(url: string): boolean {
  const host = new URL(url).hostname.toLowerCase();
  return EXCLUDED_NAMES.test(host) || EXCLUDED_DOMAINS.some((domain) => host === domain || host.endsWith(`.${domain}`));
}

const NOT_A_COMPANY = /^(?:a|an|the|we|our|your|you|home|top|best|leading|various|multiple|urgent|urgently|now|who|mnc|mncs|startup|startups|companies|company|jobs?|\d+)\b|\b(?:jobs|companies|startups)$/i;

/** A guess from titles like "Data Analyst at Acme" or "Acme is hiring Data Analysts". Empty when unsure. */
export function companyFromTitle(title: string, query = ""): string {
  const main = title.split(/\s+[|•·]\s+/)[0]!.replace(/^[^\p{L}\p{N}]+/u, "").trim();
  const guess =
    /^(.{2,40}?)\s+is\s+hiring\b/i.exec(main)?.[1] ??
    /^([A-Z][\w&.'-]*(?:\s[A-Z][\w&.'-]*){0,3})\s+[Hh]iring\s+[A-Z]/.exec(main)?.[1] ??
    /\sat\s+([A-Z0-9][\w&.' ]{1,40}?)(?=\s+(?:in|for)\s|\s+[-–—]\s|\s*[,(:]|$)/.exec(main)?.[1] ??
    "";
  // In "Data Analyst at Pune", the name is the place that was searched for.
  if (query.toLowerCase().split(/\W+/).includes(guess.trim().toLowerCase())) return "";
  return NOT_A_COMPANY.test(guess) || /[:!?]/.test(guess) ? "" : guess.trim();
}

/** Tavily returns Markdown. Its marks would end up inside quotes, so they are removed. */
export function markdownToText(markdown: string): string {
  return tidy(
    markdown
      .replace(/!\[[^\]\n]*\]\([^)\n]*\)/g, "")
      .replace(/\[([^\]\n]*)\]\([^)\n]*\)/g, "$1")
      .replace(/^[^\S\n]{0,3}#{1,6}[^\S\n]+/gm, "")
      .replace(/^([^\S\n]*)[*+][^\S\n]+/gm, "$1- ")
      .replace(/\*\*|__/g, "")
      .replace(/\\([\\`*_{}[\]()#+.!-])/g, "$1"),
  );
}

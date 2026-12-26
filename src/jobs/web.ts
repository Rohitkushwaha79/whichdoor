import type { Filters, SourceJob } from "../types.ts";
import { SourceError } from "../types.ts";
import { httpsUrl } from "./boards.ts";
import { tidy } from "./html.ts";
import type { Http } from "./http.ts";

const MAX_RESULTS = 10;
/** Asked for in each search. More than needed, because many results turn out to be lists of jobs. */
const ASK_FOR = 15;
/** So that one website does not fill the whole result. */
const MAX_PER_SITE = 3;
const SNIPPET_CHARS = 300;

/** Job sites that WhichDoor does not read automatically, and social media. */
const EXCLUDED_DOMAINS = [
  "linkedin.com", "naukri.com", "indeed.com", "internshala.com", "glassdoor.com", "glassdoor.co.in",
  "instagram.com", "facebook.com", "fb.com", "x.com", "twitter.com", "youtube.com", "youtu.be",
  "tiktok.com", "pinterest.com", "reddit.com", "telegram.org", "telegram.me", "t.me",
];
/** Pages on these sites could not be read in our tests, so a job found there could never be checked. Himalayas has its own search. */
const UNREADABLE_DOMAINS = ["foundit.in", "apna.co", "aijobs.net", "simplyhired.co.in", "jooble.org", "jobaaj.com", "remoterocketship.com", "adzuna.in", "himalayas.app"];
/** Systems on which companies publish their own openings. */
const COMPANY_SYSTEMS = ["greenhouse.io", "lever.co", "ashbyhq.com", "smartrecruiters.com", "workable.com", "recruitee.com"];
/** Job sites with one page for each job, which can be read. */
const JOB_SITES = ["wellfound.com", "cutshort.io", "shine.com", "instahyre.com"];
/** Big sites have many national addresses, such as indeed.co.in, so these match on the name alone. */
const EXCLUDED_NAMES = /(?:^|\.)(?:linkedin|naukri|indeed|internshala|glassdoor|instagram|facebook|twitter|youtube|tiktok|pinterest|reddit|telegram)\./;

export interface WebKeys { tavilyKey?: string; serperKey?: string }
interface Found { title?: string; url?: string; text?: string }

export async function searchWeb(
  http: Http,
  { tavilyKey, serperKey }: WebKeys,
  query: string,
  signal: AbortSignal,
  posted: NonNullable<Filters["posted"]> = "month",
): Promise<{ provider: "tavily" | "serper"; jobs: SourceJob[] }> {
  let tavilyError: SourceError | undefined;
  if (tavilyKey) {
    try {
      return { provider: "tavily", jobs: toJobs(await tavilySearch(http, tavilyKey, query, posted, signal), query) };
    } catch (error) {
      if (!(error instanceof SourceError)) throw error;
      tavilyError = error;
    }
  }
  if (!serperKey) throw tavilyError ?? new SourceError("bad_key", "No web search key is set.");
  try {
    return { provider: "serper", jobs: toJobs(await serperSearch(http, serperKey, query, posted, signal), query) };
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

async function tavilySearch(http: Http, key: string, query: string, posted: string, signal: AbortSignal): Promise<Found[]> {
  const search = async (filter: object): Promise<Found[]> => {
    // Old postings are often filled already, so only recent pages are asked for.
    const body = { query, max_results: ASK_FOR, time_range: posted, ...filter };
    const { results = [] } = await http.postJson<{ results?: { url: string; title: string; content: string }[] }>(
      "https://api.tavily.com/search", body, tavilyHeaders(key), signal);
    return results.map(({ title, url, content }) => ({ title, url, text: content }));
  };
  // A general search returns mostly lists of jobs, so companies' own pages and job sites are searched separately.
  const searches = await Promise.allSettled([
    search({ include_domains: COMPANY_SYSTEMS }),
    search({ include_domains: JOB_SITES }),
    search({ exclude_domains: [...EXCLUDED_DOMAINS, ...UNREADABLE_DOMAINS] }),
  ]);
  const lists = searches.map((result) => (result.status === "fulfilled" ? result.value : []));
  const failed = searches.find((result) => result.status === "rejected");
  if (failed && lists.every((list) => !list.length)) throw failed.reason;
  // Taken in turn, so that each kind of website gets a place.
  return Array.from({ length: ASK_FOR }, (_, i) => lists.map((list) => list[i])).flat().filter((item) => item !== undefined);
}

const tavilyHeaders = (key: string) => ({ Authorization: `Bearer ${key}` });

async function serperSearch(http: Http, key: string, query: string, posted: string, signal: AbortSignal): Promise<Found[]> {
  const { organic = [] } = await http.postJson<{ organic?: { title: string; link: string; snippet?: string }[] }>(
    "https://google.serper.dev/search", { q: query, gl: "in", num: 10, tbs: `qdr:${posted[0]}` }, { "X-API-KEY": key }, signal);
  return organic.map(({ title, link, snippet }) => ({ title, url: link, text: snippet }));
}

function toJobs(found: Found[], query: string): SourceJob[] {
  const perSite = new Map<string, number>();
  const seen = new Set<string>();
  return found
    .filter((item): item is Found & { title: string; url: string } => Boolean(item.title && httpsUrl(item.url) && !isExcluded(item.url!) && !isList(item.title, item.url!)))
    // The page with the application form belongs to the same job.
    .map((item) => ({ ...item, url: item.url.replace(/\/(?:apply|application)\/?$/, "") }))
    .filter(({ url }) => {
      const site = siteOf(url);
      if (seen.has(url) || (perSite.get(site) ?? 0) >= MAX_PER_SITE) return false;
      seen.add(url);
      perSite.set(site, (perSite.get(site) ?? 0) + 1);
      return true;
    })
    .slice(0, MAX_RESULTS)
    .map(({ title, url, text = "" }) => ({
      title: shortTitle(title),
      company: companyFromTitle(title, query) || companyFromUrl(url),
      location: "",
      url,
      source: "web",
      snippet: tidy(text).replace(/\s+/g, " ").slice(0, SNIPPET_CHARS),
    }));
}

/** Checked here as well as in the request, because Serper has no such option. */
function isExcluded(url: string): boolean {
  const host = new URL(url).hostname.toLowerCase();
  return EXCLUDED_NAMES.test(host) || [...EXCLUDED_DOMAINS, ...UNREADABLE_DOMAINS].some((domain) => host === domain || host.endsWith(`.${domain}`));
}

/** Without the website's own name, such as "Data Analyst - Shine.com". */
function shortTitle(title: string): string {
  const short = title
    .replace(/^Job Application for\s+/i, "")
    .replace(/\s+[|–—-]\s+(?:Wellfound|Shine\.com|SmartRecruiters|Cutshort|Instahyre|JobLeads(?:\.com)?|Jobs by Workable)\s*$/i, "")
    .trim();
  return short || title.trim();
}

const siteOf = (url: string): string => new URL(url).hostname.toLowerCase().replace(/^www\./, "");

/** Pages such as "1251 Data Analyst Jobs in India", which have no requirements to check. */
export function isList(title: string, url: string): boolean {
  const { pathname } = new URL(url);
  if (/\/(?:search|job-search|jobs-search|blog)(?:\/|$)|-jobs(?:-in-[\w-]+)?\/?$/i.test(pathname)) return true;
  // On these systems the first part of the path is the company, and a job always has more after it.
  if (COMPANY_SYSTEMS.some((domain) => siteOf(url).endsWith(domain))) return pathname.split("/").filter(Boolean).length < 2;
  const main = title.split(/\s[|–—]\s/)[0]!;
  return /\b(?:jobs|vacancies|openings)\b/i.test(main) && !/\bhiring\b/i.test(main);
}

/** Such as "Paytm" from jobs.lever.co/paytm/123. */
function companyFromUrl(url: string): string {
  if (!/^(?:jobs\.(?:lever\.co|ashbyhq\.com|smartrecruiters\.com)|(?:job-)?boards\.greenhouse\.io|apply\.workable\.com)$/.test(siteOf(url))) return "";
  const name = (new URL(url).pathname.split("/")[1] ?? "").replace(/(?:%20|[-_])+/g, " ").trim();
  return name.length > 1 && !/^(?:embed|j)$/i.test(name) ? name[0]!.toUpperCase() + name.slice(1) : "";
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

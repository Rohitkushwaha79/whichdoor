import type { Board, SourceJob } from "../types.ts";
import { SourceError } from "../types.ts";
import { jobTypeOf } from "./filters.ts";
import { decodeEntities, htmlToText, tidy } from "./html.ts";
import type { Http } from "./http.ts";
import { countryName, namesCountry } from "./location.ts";

type BoardSource = "greenhouse" | "lever" | "ashby" | "smartrecruiters";

/** One job board system. To support another, write one of these and add it to SYSTEMS. */
interface BoardSystem {
  /** `company` is only a fallback name for systems that do not say it. Null when there is no board. */
  load(http: Http, slug: string, company: string, signal: AbortSignal): Promise<Board | null>;
  /** `ref` is "slug/id", as set by load. */
  read(http: Http, slug: string, id: string, signal: AbortSignal): Promise<string>;
}

// ---------- Greenhouse ----------
interface GreenhouseJob {
  id: number;
  title: string;
  absolute_url: string;
  location?: { name?: string };
  first_published?: string;
  updated_at?: string;
  company_name?: string;
}

const greenhouse: BoardSystem = {
  async load(http, slug, company, signal) {
    const { jobs } = await http.getJson<{ jobs: GreenhouseJob[] }>(`https://boards-api.greenhouse.io/v1/boards/${slug}/jobs`, signal);
    const fallback = `https://job-boards.greenhouse.io/${slug}`;
    return {
      company: jobs[0]?.company_name?.trim() || company,
      url: greenhouseBoardUrl(jobs[0]?.absolute_url, slug) ?? fallback,
      source: "greenhouse",
      jobs: jobs.map((job) => ({
        title: job.title.trim(),
        company: job.company_name?.trim() || company,
        location: job.location?.name?.trim() ?? "",
        url: httpsUrl(job.absolute_url) ?? `${fallback}/jobs/${job.id}`,
        source: "greenhouse",
        date: isoDate(job.first_published, "posted") ?? isoDate(job.updated_at, "updated"),
        ref: `${slug}/${job.id}`,
      })),
    };
  },
  async read(http, slug, id, signal) {
    const { content } = await http.getJson<{ content?: string }>(`https://boards-api.greenhouse.io/v1/boards/${slug}/jobs/${id}`, signal);
    // The HTML itself arrives escaped ("&lt;p&gt;"), so it is decoded once before it can be read as HTML.
    return htmlToText(decodeEntities(content ?? ""));
  },
};

/** European boards live on another host, which only the job links reveal. */
function greenhouseBoardUrl(jobUrl: string | undefined, slug: string): string | undefined {
  const url = httpsUrl(jobUrl);
  const host = url && new URL(url).host;
  return host?.endsWith(".greenhouse.io") ? `https://${host}/${slug}` : undefined;
}

// ---------- Lever ----------
interface LeverJob {
  id: string;
  text: string;
  categories?: { location?: string; allLocations?: string[]; commitment?: string };
  country?: string | null;
  createdAt?: number;
  descriptionPlain?: string;
  lists?: { text: string; content: string }[];
  additionalPlain?: string;
  hostedUrl: string;
  salaryRange?: { min?: number; max?: number; currency?: string; interval?: string };
}

const lever: BoardSystem = {
  async load(http, slug, company, signal) {
    const jobs = await http.getJson<LeverJob[]>(`https://api.lever.co/v0/postings/${slug}?mode=json`, signal);
    return {
      company,
      url: `https://jobs.lever.co/${slug}`,
      source: "lever",
      jobs: jobs.map((job) => ({
        title: job.text.trim(),
        company,
        location: leverLocation(job),
        url: httpsUrl(job.hostedUrl) ?? `https://jobs.lever.co/${slug}/${job.id}`,
        source: "lever",
        date: isoDate(job.createdAt, "posted"),
        pay: leverPay(job.salaryRange),
        type: jobTypeOf(job.categories?.commitment),
        text: leverText(job),
        ref: `${slug}/${job.id}`,
      })),
    };
  },
  async read(http, slug, id, signal) {
    return leverText(await http.getJson<LeverJob>(`https://api.lever.co/v0/postings/${slug}/${id}?mode=json`, signal));
  },
};

/** Requirements usually sit in `lists`, not in the description. */
function leverText({ descriptionPlain, lists = [], additionalPlain }: LeverJob): string {
  const sections = lists.map(({ text, content }) => `${htmlToText(text)}\n${htmlToText(content)}`);
  return tidy([descriptionPlain, ...sections, additionalPlain].filter(Boolean).join("\n\n"));
}

function leverLocation({ categories = {}, country }: LeverJob): string {
  const { location = "", allLocations = [] } = categories;
  const all = joinLocations([location, ...allLocations]);
  // "Remote" alone would look open to everyone, so the country Lever gives is added.
  return country && !namesCountry(all, country) ? joinParts(all, countryName(country)) : all;
}

function leverPay(range: LeverJob["salaryRange"]): string | undefined {
  if (!range?.currency || !(range.min || range.max)) return undefined;
  const amounts = [...new Set([range.min, range.max].filter(Boolean))].map((n) => n!.toLocaleString("en-US"));
  const interval = range.interval?.replace(/-salary$|-wage$/, "").replaceAll("-", " ") ?? "";
  return `${range.currency} ${amounts.join(" to ")} ${interval}`.trim();
}

// ---------- Ashby ----------
interface AshbyJob {
  id: string;
  title: string;
  location?: string;
  secondaryLocations?: { location?: string }[];
  publishedAt?: string;
  isListed?: boolean;
  isRemote?: boolean | null;
  employmentType?: string;
  descriptionPlain?: string;
  descriptionHtml?: string;
  jobUrl: string;
  address?: { postalAddress?: { addressCountry?: string } } | null;
  shouldDisplayCompensationOnJobPostings?: boolean;
  compensation?: { compensationTierSummary?: string | null };
}

const ashby: BoardSystem = {
  async load(http, slug, company, signal) {
    const { jobs } = await http.getJson<{ jobs: AshbyJob[] }>(ashbyUrl(slug), signal);
    return {
      company,
      url: `https://jobs.ashbyhq.com/${slug}`,
      source: "ashby",
      jobs: jobs.filter((job) => job.isListed !== false).map((job) => ({
        title: job.title.trim(),
        company,
        location: ashbyLocation(job),
        url: httpsUrl(job.jobUrl) ?? `https://jobs.ashbyhq.com/${slug}/${job.id}`,
        source: "ashby",
        date: isoDate(job.publishedAt, "posted"),
        pay: (job.shouldDisplayCompensationOnJobPostings !== false && job.compensation?.compensationTierSummary) || undefined,
        type: jobTypeOf(job.employmentType),
        text: ashbyText(job),
        ref: `${slug}/${job.id}`,
      })),
    };
  },
  // Ashby has no address for a single job, so the board is loaded again (usually from memory).
  async read(http, slug, id, signal) {
    const { jobs } = await http.getJson<{ jobs: AshbyJob[] }>(ashbyUrl(slug), signal);
    const job = jobs.find((candidate) => candidate.id === id);
    if (!job) throw new SourceError("not_found", "This job is no longer on the company's board.");
    return ashbyText(job);
  },
};

const ashbyUrl = (slug: string) => `https://api.ashbyhq.com/posting-api/job-board/${slug}?includeCompensation=true`;

/** The plain version puts headings in capitals, so the HTML gives more natural text. */
const ashbyText = (job: AshbyJob) => htmlToText(job.descriptionHtml ?? "") || tidy(job.descriptionPlain ?? "");

function ashbyLocation({ location = "", secondaryLocations = [], address, isRemote }: AshbyJob): string {
  const all = joinLocations([location, ...secondaryLocations.map((other) => other.location ?? "")]);
  const country = address?.postalAddress?.addressCountry;
  const withCountry = country && !all.toLowerCase().includes(country.toLowerCase()) ? joinParts(all, country) : all;
  return withRemote(withCountry, isRemote);
}

// ---------- SmartRecruiters ----------
interface SmartRecruitersJob {
  id: string;
  name: string;
  location?: { city?: string; country?: string; fullLocation?: string; remote?: boolean };
  releasedDate?: string;
  typeOfEmployment?: { label?: string };
  company?: { identifier?: string; name?: string };
}
interface SmartRecruitersPage { totalFound: number; content: SmartRecruitersJob[] }
interface SmartRecruitersDetail { jobAd?: { sections?: Record<string, { title?: string; text?: string } | undefined> } }

const PAGE_SIZE = 100;
/** Very large employers list thousands of jobs. Reading them all would take longer than a tool may run. */
const MAX_PAGES = 5;
const SECTIONS = ["companyDescription", "jobDescription", "qualifications", "additionalInformation"];

const smartrecruiters: BoardSystem = {
  async load(http, slug, company, signal) {
    const page = (n: number) =>
      http.getJson<SmartRecruitersPage>(
        `https://api.smartrecruiters.com/v1/companies/${slug}/postings?limit=${PAGE_SIZE}${n ? `&offset=${n * PAGE_SIZE}` : ""}`, signal);
    const first = await page(0);
    // An unknown company gets a normal reply with no jobs, so an empty list means there is no board.
    if (first.content.length === 0) return null;
    const pages = Math.min(Math.ceil(first.totalFound / PAGE_SIZE), MAX_PAGES);
    const rest = await Promise.all(Array.from({ length: pages - 1 }, (_, i) => page(i + 1)));
    const jobs = [first, ...rest].flatMap(({ content }) => content);

    return {
      company: jobs[0]?.company?.name?.trim() || company,
      url: `https://careers.smartrecruiters.com/${jobs[0]?.company?.identifier ?? slug}`,
      source: "smartrecruiters",
      jobs: jobs.map((job) => ({
        title: job.name.trim(),
        company: job.company?.name?.trim() || company,
        location: withRemote(job.location?.fullLocation ?? joinParts(job.location?.city, countryName(job.location?.country ?? "")), job.location?.remote),
        url: `https://jobs.smartrecruiters.com/${job.company?.identifier ?? slug}/${job.id}`,
        source: "smartrecruiters",
        date: isoDate(job.releasedDate, "posted"),
        type: jobTypeOf(job.typeOfEmployment?.label),
        ref: `${slug}/${job.id}`,
      })),
    };
  },
  async read(http, slug, id, signal) {
    const { jobAd } = await http.getJson<SmartRecruitersDetail>(`https://api.smartrecruiters.com/v1/companies/${slug}/postings/${id}`, signal);
    return SECTIONS.map((name) => jobAd?.sections?.[name])
      .filter((section) => section?.text)
      .map((section) => `${section!.title ?? ""}\n${htmlToText(section!.text!)}`.trim())
      .join("\n\n");
  },
};

// ---------- All systems ----------
const SYSTEMS: Record<BoardSource, BoardSystem> = { greenhouse, lever, ashby, smartrecruiters };

/** Shorter than the time limit of one tool, so that a slow system cannot cost us a board that was already found. */
const SEARCH_MS = 12_000;

/** Tries likely addresses on every system at once. Null when the company has no public board on any of them. */
export async function findBoard(http: Http, company: string, signal: AbortSignal, searchMs = SEARCH_MS): Promise<Board | null> {
  const enough = AbortSignal.any([signal, AbortSignal.timeout(searchMs)]);
  const attempts = slugsFor(company).flatMap(({ slug, exact }) =>
    Object.values(SYSTEMS).map(async (system) => {
      // Lever and Ashby repeat the name they are given, so a shortened guess must not carry the full name.
      const board = await system.load(http, slug, exact ? company.trim() : slug, enough);
      const nameIsUnknown = !exact && (system === lever || system === ashby);
      return { exact, board: board && nameIsUnknown ? { ...board, guessed: true as const } : board };
    }));
  // allSettled, because one system being down must not hide a board found on another.
  const results = await Promise.allSettled(attempts);
  signal.throwIfAborted();

  const found: { exact: boolean; board: Board }[] = [];
  const failures: unknown[] = [];
  for (const result of results) {
    if (result.status === "rejected") {
      if (!(result.reason instanceof SourceError && result.reason.code === "not_found")) failures.push(result.reason);
    } else if (result.value.board) {
      found.push({ exact: result.value.exact, board: result.value.board });
    }
  }
  found.sort((a, b) =>
    Number(b.board.jobs.length > 0) - Number(a.board.jobs.length > 0) ||
    Number(b.exact) - Number(a.exact) ||
    b.board.jobs.length - a.board.jobs.length);

  if (found[0]) return found[0].board;
  // "No board" would be a false claim when some systems never answered.
  if (failures.length > 0) {
    const reasons = [...new Set(failures.map((e) => (e instanceof Error ? e.message : String(e))))].join(" ");
    throw new SourceError("source_down", `Some job board systems could not be checked. ${reasons}`);
  }
  return null;
}

export function readBoardJob(http: Http, job: SourceJob, signal: AbortSignal): Promise<string> {
  const system = SYSTEMS[job.source as BoardSource];
  const [slug, id] = job.ref?.split("/") ?? [];
  if (!system || !slug || !id) throw new SourceError("not_found", "There is no way to open the text of this job.");
  return system.read(http, slug, id, signal);
}

const LEGAL_ENDING = /\s+(?:private|pvt|limited|ltd|inc|incorporated|llc|llp|corp|corporation|plc|gmbh)$/;
const COMMON_ENDING = /\s+(?:technologies|technology|software|solutions|india|ai)$/;

/** "Pine Labs Pvt Ltd" gives "pinelabs" and "pine-labs". Shorter guesses are marked as not exact. */
export function slugsFor(company: string): { slug: string; exact: boolean }[] {
  const plain = company
    .normalize("NFKD")
    .replace(/\p{M}|['’]/gu, "")
    .toLowerCase()
    .replace(/\(.*?\)/g, " ")
    .replace(/\.(?:com|in|io|co|ai|org|net)\b/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  const full = removeEndings(plain, LEGAL_ENDING);
  const short = removeEndings(full, COMMON_ENDING);

  const slugs = new Map<string, boolean>();
  for (const name of [full, short]) {
    for (const slug of [name.replaceAll(" ", ""), name.replaceAll(" ", "-")]) {
      if (slug && !slugs.has(slug)) slugs.set(slug, name === full);
    }
  }
  return [...slugs].map(([slug, exact]) => ({ slug, exact }));
}

function removeEndings(name: string, ending: RegExp): string {
  let result = name;
  while (ending.test(result)) result = result.replace(ending, "");
  return result;
}

// ---------- Small helpers ----------
const joinLocations = (locations: string[]) => [...new Set(locations.map((l) => l.trim()).filter(Boolean))].join("; ");
const joinParts = (...parts: (string | undefined)[]) => parts.filter(Boolean).join(", ");
const withRemote = (location: string, remote?: boolean | null) =>
  remote && !/remote/i.test(location) ? (location ? `Remote, ${location}` : "Remote") : location;

export function httpsUrl(url: string | undefined): string | undefined {
  return url && URL.canParse(url) && new URL(url).protocol === "https:" ? url : undefined;
}

function isoDate(value: string | number | undefined, kind: "posted" | "updated"): SourceJob["date"] {
  const time = new Date(value ?? NaN);
  return Number.isNaN(time.getTime()) ? undefined : { value: time.toISOString(), kind };
}

import type { Filters, JobType, SourceJob } from "../types.ts";
import { filterMismatch, jobTypeOf } from "./filters.ts";
import { htmlToText } from "./html.ts";
import type { Http } from "./http.ts";
import { namesCountry } from "./location.ts";

interface HimalayasJob {
  title: string;
  excerpt?: string;
  employmentType?: string;
  companyName: string;
  minSalary: number | null;
  maxSalary: number | null;
  salaryPeriod?: string | null;
  currency: string | null;
  locationRestrictions?: string[];
  description?: string;
  pubDate?: number;
  applicationLink: string;
}

/** A job may be open to 50 countries. Listing them all would only cost tokens. */
const MAX_COUNTRIES_SHOWN = 5;
/** With a date filter, more pages are read until there are this many recent jobs. */
const ENOUGH_JOBS = 15;
const MAX_PAGES = 3;
const TYPE_NAMES: Record<JobType, string> = { "full-time": "Full Time", "part-time": "Part Time", contract: "Contractor", internship: "Intern" };

export async function searchHimalayas(
  http: Http,
  { query, country, level, type, posted }: { query: string; country: string; level: string; type?: JobType; posted?: Filters["posted"] },
  signal: AbortSignal,
): Promise<{ total: number; jobs: SourceJob[] }> {
  const url = new URL("https://himalayas.app/jobs/api/search");
  url.searchParams.set("country", country.trim().toUpperCase());
  url.searchParams.set("q", query.trim());
  if (level !== "any") url.searchParams.set("seniority", level);

  if (type) url.searchParams.set("employment_type", TYPE_NAMES[type]);
  // Most jobs are less than a month old, so for that the best matches come first. For less, the newest do.
  const newestFirst = posted === "day" || posted === "week";
  if (newestFirst) url.searchParams.set("sort", "recent");

  const found: SourceJob[] = [];
  let total = 0;
  for (let page = 1; page <= (posted ? MAX_PAGES : 1); page++) {
    if (page > 1) url.searchParams.set("page", String(page));
    const { totalCount = 0, jobs = [] } = await http.getJson<{ totalCount?: number; jobs?: HimalayasJob[] }>(url.href, signal);
    total = totalCount;
    const recent = jobs.map((job) => toSourceJob(job, country)).filter((job) => !filterMismatch(job, { posted }));
    found.push(...recent);
    // Sorted by date, so one job that is too old means that all later ones are too.
    if (!jobs.length || found.length >= ENOUGH_JOBS || (newestFirst && recent.length < jobs.length)) break;
  }
  // The site counts jobs of any age, so that number would be wrong here.
  return { total: posted ? found.length : total, jobs: found };
}

function toSourceJob(job: HimalayasJob, country: string): SourceJob {
  return {
    title: job.title.trim(),
    company: job.companyName.trim(),
    location: location(job.locationRestrictions ?? [], country),
    // Himalayas asks for this link to be used exactly as given.
    url: job.applicationLink,
    source: "himalayas",
    // pubDate changes whenever the job is edited, so calling it "posted" would be wrong.
    date: job.pubDate ? { value: new Date(job.pubDate * 1000).toISOString(), kind: "updated" } : undefined,
    pay: pay(job),
    type: jobTypeOf(job.employmentType),
    snippet: job.excerpt ? htmlToText(job.excerpt) : undefined,
    text: job.description ? htmlToText(job.description) : undefined,
  };
}

function location(countries: string[], country: string): string {
  if (countries.length === 0) return "Remote, worldwide";
  if (countries.length <= MAX_COUNTRIES_SHOWN) return `Remote: ${countries.join(", ")}`;
  const own = countries.find((name) => namesCountry(name, country));
  return `Remote: ${own ?? countries[0]} and ${countries.length - 1} other countries`;
}

const PERIODS: Record<string, string> = { annual: "per year", monthly: "per month", weekly: "per week", daily: "per day", hourly: "per hour" };

function pay({ minSalary, maxSalary, currency, salaryPeriod }: HimalayasJob): string | undefined {
  const amounts = [...new Set([minSalary, maxSalary].filter((n): n is number => Boolean(n)))];
  // A number without a currency could mislead by a factor of 80.
  if (amounts.length === 0 || !currency) return undefined;
  const range = amounts.map((n) => n.toLocaleString("en-US")).join(" to ");
  return [currency, range, PERIODS[salaryPeriod ?? ""]].filter(Boolean).join(" ");
}

import type { SourceJob } from "../types.ts";
import { htmlToText } from "./html.ts";
import type { Http } from "./http.ts";
import { namesCountry } from "./location.ts";

interface HimalayasJob {
  title: string;
  excerpt?: string;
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

export async function searchHimalayas(
  http: Http,
  { query, country, level }: { query: string; country: string; level: string },
  signal: AbortSignal,
): Promise<{ total: number; jobs: SourceJob[] }> {
  const url = new URL("https://himalayas.app/jobs/api/search");
  url.searchParams.set("country", country.trim().toUpperCase());
  url.searchParams.set("q", query.trim());
  if (level !== "any") url.searchParams.set("seniority", level);

  const { totalCount = 0, jobs = [] } = await http.getJson<{ totalCount?: number; jobs?: HimalayasJob[] }>(url.href, signal);
  return { total: totalCount, jobs: jobs.map((job) => toSourceJob(job, country)) };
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

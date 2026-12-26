import { applyFilters, filterTexts, preferredCity } from "../jobs/filters.ts";
import type { Filters, Job } from "../types.ts";
import type { Tool } from "./index.ts";
import { fail, WHY } from "./validate.ts";

const MAX_RESULTS = 15;
const LEVELS: Record<NonNullable<Filters["level"]>, string> = { entry: "Entry-level", mid: "Mid-level", senior: "Senior" };
const DAY_MS = 24 * 60 * 60_000;

export const searchJobs: Tool = {
  name: "search_jobs",
  description:
    "Search live remote jobs by role or skill. Returns job IDs, titles and companies, not full requirements. Use read_job before judging a job. Try different titles if results are poor.",
  parameters: {
    type: "object",
    properties: {
      why: WHY,
      query: { type: "string", description: "A role or skill, 1 to 5 words, such as 'data analyst'." },
      country: { type: "string", description: "Two-letter country code, such as IN." },
      level: {
        type: "string",
        enum: ["Entry-level", "Mid-level", "Senior", "any"],
        description: "Seniority to search. Use Entry-level for freshers.",
      },
    },
    required: ["why", "query", "country", "level"],
  },
  example: { why: "Find entry-level roles that match the goal.", query: "data analyst", country: "IN", level: "Entry-level" },

  async run(input, { sources, registry, profile, signal }) {
    const { query, country, level: guess } = input as { query: string; country: string; level: string };
    const { filters = {} } = profile;
    const level = filters.level ? LEVELS[filters.level] : guess;
    if (!/^[a-z]{2}$/i.test(country)) {
      return fail("invalid_input", `"country" must be a two-letter code, not "${country}".`, `The user's country is ${profile.country}. Call search_jobs again with "country": "${profile.country}".`);
    }

    const found = await sources.searchRemote({ query, country: country.toUpperCase(), level, ...(filters.type && { type: filters.type }), ...(filters.posted && { posted: filters.posted }) }, signal);
    signal.throwIfAborted();
    const { fitting } = applyFilters(found.jobs, filters);
    if (!fitting.length) {
      return fail("no_results", `No jobs matched '${query}'${withFilters(filters)}.`, filters.level ? "Use a shorter, more common title." : "Use a shorter, more common title, or set level to 'any'.");
    }
    const jobs = uniqueById(fitting.slice(0, MAX_RESULTS).map((job) => registry.add(job, "unconfirmed")));
    const city = preferredCity(profile);
    return {
      ok: true,
      data: { total: found.total, shown: jobs.length, jobs: jobs.map(jobRow) },
      ...(city && { note: `These are remote jobs, but the user prefers ${city}. If search_web is available, read its results for ${city} first.` }),
    };
  },
};

/** For messages, such as " with the filters Past week, Remote". Empty without filters. */
export function withFilters(filters: Filters | undefined): string {
  const texts = filterTexts(filters);
  return texts.length ? ` with the user's filters: ${texts.join(", ")}` : "";
}

/** How a job looks in a list. It never includes a link, so the AI has no link to repeat or change. */
export function jobRow(job: Job) {
  return {
    id: job.id,
    title: withoutLinks(job.title),
    // JSON leaves out undefined fields, which keeps the result short.
    company: job.company || undefined,
    location: shorten(job.location, 100) || undefined,
    date: dateText(job.date),
    pay: job.pay || undefined,
    ...(job.type && { type: job.type }),
  };
}

/** Such as "posted 9 days ago". Models are poor at working out the age of a date. */
export function dateText(date: Job["date"]): string | undefined {
  const time = Date.parse(date?.value ?? "");
  if (!date || Number.isNaN(time)) return undefined;
  const days = Math.max(0, Math.floor((Date.now() - time) / DAY_MS));
  if (days === 0) return `${date.kind} today`;
  if (days === 1) return `${date.kind} yesterday`;
  return days < 60 ? `${date.kind} ${days} days ago` : `${date.kind} ${Math.round(days / 30)} months ago`;
}

export function withoutLinks(text: string): string {
  return text.replace(/\b(?:https?:\/\/|www\.)\S+/gi, "").replace(/\s+/g, " ").trim();
}

export function shorten(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;
}

export function uniqueById(jobs: Job[]): Job[] {
  return [...new Map(jobs.map((job) => [job.id, job])).values()];
}

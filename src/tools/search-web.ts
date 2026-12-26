import { applyFilters, preferredCity, withFilterWords } from "../jobs/filters.ts";
import type { Job } from "../types.ts";
import type { Tool } from "./index.ts";
import { jobRow, shorten, uniqueById, withFilters, withoutLinks } from "./search-jobs.ts";
import { fail, WHY } from "./validate.ts";

const MAX_RESULTS = 10;
const SNIPPET_CHARS = 240;

export const searchWeb: Tool = {
  name: "search_web",
  description:
    "Search the wider web for job postings that search_jobs cannot find, including office-based jobs. Results may be reposts: use find_company_jobs to confirm them with the company.",
  parameters: {
    type: "object",
    properties: {
      why: WHY,
      query: { type: "string", description: "Role, level and place, such as 'data analyst fresher Pune'." },
    },
    required: ["why", "query"],
  },
  example: { why: "Look for office jobs near the user.", query: "data analyst fresher Pune" },

  async run(input, { sources, registry, profile, signal }) {
    const { query } = input as { query: string };
    const { filters } = profile;
    const found = await sources.searchWeb(withFilterWords(query, filters), signal, filters?.posted);
    signal.throwIfAborted();
    const { fitting } = applyFilters(found.jobs, filters);
    if (!fitting.length) {
      return fail("no_results", `The web search found no job postings for '${query}'${withFilters(filters)}.`, "Use fewer words, such as a common title and a city, or use search_jobs.");
    }
    const jobs = uniqueById(fitting.slice(0, MAX_RESULTS).map((job) => registry.add(job, "unconfirmed")));
    const city = preferredCity(profile);
    const near = city
      ? `The user prefers ${city}, so read at least 3 of these now, before any remote job.`
      : "Read at least 3 of these too, so that the jobs do not all come from one website.";
    return {
      ok: true,
      data: { shown: jobs.length, jobs: jobs.map(webRow) },
      note: `Some results are articles or lists of jobs: skip those. ${near} If the company is known, also call find_company_jobs with confirm_job_id.`,
    };
  },
};

function webRow(job: Job) {
  return {
    ...jobRow(job),
    website: websiteName(job.url),
    snippet: shorten(withoutLinks(job.snippet ?? ""), SNIPPET_CHARS) || undefined,
  };
}

export function websiteName(url: string): string | undefined {
  return URL.canParse(url) ? new URL(url).hostname.replace(/^www\./, "") : undefined;
}

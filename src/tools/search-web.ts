import type { Job } from "../types.ts";
import type { Tool } from "./index.ts";
import { isRemote, jobRow, shorten, uniqueById, withoutLinks } from "./search-jobs.ts";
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
    const found = await sources.searchWeb(query, signal);
    signal.throwIfAborted();
    if (!found.jobs.length) {
      return fail("no_results", `The web search found no job postings for '${query}'.`, "Use fewer words, such as a common title and a city, or use search_jobs.");
    }
    const jobs = uniqueById(found.jobs.slice(0, MAX_RESULTS).map((job) => registry.add(job, "unconfirmed")));
    const near = profile.place && !isRemote(profile.place)
      ? `The user prefers ${profile.place}, so read at least 3 of these now, before any remote job.`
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

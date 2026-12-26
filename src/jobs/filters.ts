import type { Filters, JobType, Profile, SourceJob } from "../types.ts";

/** The choices in the form, in order. The words are also used for the AI and in the log. */
export const FILTER_CHOICES = {
  posted: { day: "Past 24 hours", week: "Past week", month: "Past month" },
  workplace: { remote: "Remote", office: "On-site or hybrid" },
  type: { "full-time": "Full-time", "part-time": "Part-time", contract: "Contract", internship: "Internship" },
  level: { entry: "Entry level", mid: "Mid level", senior: "Senior" },
} as const satisfies { [K in keyof Required<Filters>]: Record<Required<Filters>[K], string> };

const FILTER_NAMES = Object.keys(FILTER_CHOICES) as (keyof Filters)[];

/** Keeps only known choices, because saved data and command-line options can hold anything. Undefined when none is set. */
export function readFilters(value: unknown): Filters | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const given = value as Record<string, unknown>;
  const valid = FILTER_NAMES.filter((name) => Object.hasOwn(FILTER_CHOICES[name], String(given[name])));
  return valid.length ? (Object.fromEntries(valid.map((name) => [name, given[name]])) as Filters) : undefined;
}

/** Such as ["Past week", "Remote"]. */
export function filterTexts(filters: Filters = {}): string[] {
  return FILTER_NAMES.flatMap((name) => (filters[name] ? [(FILTER_CHOICES[name] as Record<string, string>)[filters[name]]!] : []));
}

const DAY_MS = 86_400_000;
export const POSTED_DAYS: Record<NonNullable<Filters["posted"]>, number> = { day: 1, week: 7, month: 30 };

/** The city or area the user wants to work in. Undefined when they only want remote work. */
export function preferredCity({ place, filters }: Profile): string | undefined {
  return !place || filters?.workplace === "remote" || isRemotePlace(place) ? undefined : place;
}

export function isRemotePlace(place: string): boolean {
  return /^\W*(?:remote|work from home|wfh|any(?:where)?)\b/i.test(place);
}

/** Job sites name the types in many ways, such as "Full Time", "FullTime", "Permanent" and "Intern". */
export function jobTypeOf(label: string | undefined): JobType | undefined {
  if (!label) return undefined;
  if (/intern|trainee/i.test(label)) return "internship";
  if (/part[\s_-]?time/i.test(label)) return "part-time";
  if (/contract|freelance|temporary|fixed[\s_-]?term/i.test(label)) return "contract";
  if (/full[\s_-]?time|permanent|regular/i.test(label)) return "full-time";
  return undefined;
}

const SENIOR = /\b(?:senior|sr|principal|head|director|vp|lead(?!\s+gen))\b/i;
const JUNIOR = /\b(?:intern|internship|trainee|freshers?|junior|jr|graduate|entry[\s-]level)\b/i;
const REMOTE = /\b(?:remote|remotely|work from home|wfh|anywhere)\b/i;
const OFFICE = /\b(?:hybrid|on[\s-]?site|in[\s-]office|office[\s-]based|work from office|wfo)\b/i;
const TYPE_IN_TEXT: Record<JobType, RegExp> = {
  "full-time": /./s,
  "part-time": /\bpart[\s-]?time\b/i,
  contract: /\b(?:contract|contractor|freelance|freelancer|temporary|fixed[\s-]term)\b/i,
  internship: /\b(?:interns?|internships?|trainees?)\b/i,
};

/**
 * The first filter that a job clearly does not match, in words. Decided by code, so the AI cannot forget a filter.
 * Before the full text is known, only what is certain counts. A job the user pasted is always checked.
 */
export function filterMismatch(job: SourceJob, filters: Filters | undefined, now = Date.now()): string | undefined {
  if (!filters || job.source === "pasted") return undefined;
  const { posted, workplace, type, level } = filters;
  const { title, location, text } = job;

  const age = now - Date.parse(job.date?.value ?? "");
  if (posted && age > POSTED_DAYS[posted] * DAY_MS) return FILTER_CHOICES.posted[posted];

  // Himalayas filters its jobs by type and level itself, and lists remote jobs only.
  const isHimalayas = job.source === "himalayas";
  if (workplace === "remote" && !isHimalayas && text !== undefined && !REMOTE.test(`${title}\n${location}\n${text}`)) return FILTER_CHOICES.workplace.remote;
  if (workplace === "office" && (isHimalayas || (REMOTE.test(`${title}\n${location}`) && !OFFICE.test(`${title}\n${location}\n${text ?? ""}`)))) return FILTER_CHOICES.workplace.office;

  if (type) {
    const stated = job.type ?? jobTypeOf(title);
    if (stated ? stated !== type : text !== undefined && !TYPE_IN_TEXT[type].test(text)) return FILTER_CHOICES.type[type];
  }
  if (level && !isHimalayas) {
    const wrong = { entry: SENIOR.test(title), mid: SENIOR.test(title) || JUNIOR.test(title), senior: JUNIOR.test(title) }[level];
    if (wrong) return FILTER_CHOICES.level[level];
  }
  return undefined;
}

/** Splits a search result into the jobs that fit and the number that do not. */
export function applyFilters(jobs: SourceJob[], filters: Filters | undefined): { fitting: SourceJob[]; leftOut: number } {
  const fitting = jobs.filter((job) => !filterMismatch(job, filters));
  return { fitting, leftOut: jobs.length - fitting.length };
}

/** Adds the filters to a web search, which has no such settings. Words that are already there are not repeated. */
export function withFilterWords(query: string, filters: Filters = {}): string {
  const words = [
    filters.workplace === "remote" && !REMOTE.test(query) && "remote",
    filters.type && filters.type !== "full-time" && !TYPE_IN_TEXT[filters.type].test(query) && filters.type.replace("-", " "),
    filters.level === "entry" && filters.type !== "internship" && !JUNIOR.test(query) && "fresher",
    filters.level === "senior" && !SENIOR.test(query) && "senior",
  ].filter(Boolean);
  return [query, ...words].join(" ");
}

import { filterMismatch } from "../jobs/filters.ts";
import { urlKey } from "../jobs/registry.ts";
import type { Board, Job, SourceJob, ToolResult } from "../types.ts";
import type { Tool, ToolContext } from "./index.ts";
import { hasRead, unknownJob } from "./read-job.ts";
import { jobRow, shorten, uniqueById, withFilters, withoutLinks } from "./search-jobs.ts";
import { websiteName } from "./search-web.ts";
import { fail, WHY } from "./validate.ts";

const MAX_RESULTS = 15;
const MAX_OTHER_TITLES = 10;

export const findCompanyJobs: Tool = {
  name: "find_company_jobs",
  description:
    "Find open jobs on a company's own job board. Also use it to check whether a repost is real, by passing its ID in confirm_job_id.",
  parameters: {
    type: "object",
    properties: {
      why: WHY,
      company: { type: "string", description: "The company's name, such as 'Paytm'." },
      title_filter: { type: "string", description: "Optional word that must appear in the title." },
      confirm_job_id: { type: "string", description: "Optional ID of a repost to look for on this board." },
    },
    required: ["why", "company"],
  },
  example: { why: "Check this repost with the company.", company: "Paytm", confirm_job_id: "J7" },

  async run(input, context) {
    const { sources, registry, signal } = context;
    const { company, title_filter: titleFilter, confirm_job_id: repostId } = input as { company: string; title_filter?: string; confirm_job_id?: string };

    const repost = repostId === undefined ? undefined : registry.get(repostId);
    if (repostId !== undefined && !repost) return unknownJob(repostId, registry);
    if (repost?.source === "pasted") {
      return fail("cannot_confirm", `${repost.id} was pasted by the user, so it has no title or company to compare.`, `Judge ${repost.id} directly with read_job and check_door.`);
    }

    const board = await sources.findBoard(company, signal);
    signal.throwIfAborted();
    if (!board) {
      return fail("no_board", `No public job board was found for '${company}'.`, `The company may use another system. ${repost ? `${repost.id} keeps its label "${repost.trust}"` : "Mark the job as unconfirmed"}, or try the parent company's name.`);
    }

    const match = repost && confirmRepost(repost, board, context);
    const list = listJobs(board, titleFilter, match, context);
    const notes = [board.guessed && guessedNote(board, company), list.note].filter(Boolean);
    return {
      ok: true,
      data: { company: shorten(board.company || company, 100), board: board.source, ...(match && { confirmation: match.answer }), ...list.data },
      ...(notes.length && { note: notes.join(" ") }),
    };
  },
};

function guessedNote(board: Board, company: string): string {
  return `This board was found through a shortened name ('${board.company}'), so it might belong to another company than '${company}'. Check the company in the job text before you rely on it.`;
}

// ---------- Listing ----------

function listJobs(board: Board, titleFilter: string | undefined, match: Match | undefined, { sources, registry, profile }: ToolContext) {
  const inCountry = board.jobs.filter((job) => sources.isInCountry(job, profile.country));
  const local = inCountry.filter((job) => !filterMismatch(job, profile.filters));
  const leftOut = inCountry.length - local.length;
  const fitting = titleFilter ? local.filter((job) => titleHas(job.title, titleFilter)) : local;

  // The first 15 should be the useful ones: possible matches for the repost, then jobs like the user's role.
  const roleWords = words(profile.role);
  const score = (job: SourceJob) =>
    (match?.sameTitle.includes(job) ? 100 : 0) + roleWords.filter((word) => titleHas(job.title, word)).length;
  const best = fitting
    .filter((job) => job !== match?.official)
    .sort((a, b) => score(b) - score(a))
    .slice(0, MAX_RESULTS);
  const jobs = uniqueById(best.map((job) => registry.add(job, board.guessed ? "unconfirmed" : "official")));

  return {
    data: { open_jobs: board.jobs.length, in_user_country: inCountry.length, ...(leftOut && { left_out_by_filters: leftOut }), jobs: jobs.map(jobRow) },
    note: leftOut && !local.length
      ? `${leftOut} open jobs in the user's country do not match${withFilters(profile.filters).replace(" with", "")}. Tell the user that they can remove a filter.`
      : listNote(board, local, fitting, titleFilter, profile.country),
  };
}

function listNote(board: Board, local: SourceJob[], fitting: SourceJob[], titleFilter: string | undefined, country: string): string | undefined {
  if (!board.jobs.length) return "This company has a job board, but no open jobs on it. Try another company.";
  if (!local.length) return `None of these jobs are in ${country} or open to people there. ${board.jobs.length} exist elsewhere. Try another company.`;
  if (!fitting.length) {
    const titles = [...new Set(local.map((job) => shorten(withoutLinks(job.title), 100)))].slice(0, MAX_OTHER_TITLES);
    return `No title contains '${titleFilter}'. Titles that do exist: ${titles.join("; ")}. Use another title_filter, or leave it out.`;
  }
  if (fitting.length > MAX_RESULTS) return `Showing ${MAX_RESULTS} of ${fitting.length} jobs. Use title_filter to narrow them down.`;
  return undefined;
}

/** Every word of the filter must start a word of the title, so "analyst" finds "Analysts" but "ML" does not find "HTML". */
function titleHas(title: string, filter: string): boolean {
  const titleWords = words(title);
  return words(filter).every((wanted) => titleWords.some((word) => word.startsWith(wanted)));
}

// ---------- Confirming a repost: decided by code, never by the AI ----------

interface Match {
  answer: { job_id: string; result: "confirmed" | "not_found"; detail: string };
  official?: SourceJob;
  /** Board jobs with the repost's title, whether or not they were a match. */
  sameTitle: SourceJob[];
}

function confirmRepost(repost: Job, board: Board, context: ToolContext): Match {
  const notFound = (detail: string, sameTitle: SourceJob[] = []): Match =>
    ({ answer: { job_id: repost.id, result: "not_found", detail: `${detail} ${repost.id} stays ${repost.trust}.` }, sameTitle });

  if (repost.trust !== "unconfirmed") {
    return { answer: { job_id: repost.id, result: "confirmed", detail: `${repost.id} already comes from the company's own board.` }, sameTitle: [] };
  }
  if (board.guessed) return notFound("This board might belong to another company, so it cannot confirm a repost.");
  const samePage = board.jobs.find((job) => urlKey(job.url) === urlKey(repost.url));
  if (samePage) return confirmed(repost, samePage, board, context);

  if (!statesCompany(repost)) {
    if (!mentionsCompany(repost, board)) return notFound(`${repost.id} does not say which company it is for, and nothing in it mentions '${board.company}'.`);
  } else if (isOtherCompany(repost, board)) {
    return notFound(`${repost.id} names the company '${repost.company}', but this board belongs to '${board.company}'.`);
  }

  const { sources, profile } = context;
  const country = countryName(profile.country);
  const sameTitle = board.jobs.filter((job) => isSameTitle(repost, job, board, country));
  if (!sameTitle.length) return notFound(`No open job on this board has the title '${repost.title}'.`);

  const samePlace = sameTitle.filter((job) => placesAgree(repost.location, job.location, country));
  if (!samePlace.length) {
    return notFound(`The board has this title, but in ${listPlaces(sameTitle)}, not ${repost.location}.`, sameTitle);
  }

  const local = samePlace.filter((job) => sources.isInCountry(job, profile.country));
  if (!local.length && !repost.location.trim()) {
    return notFound(`The board has this title only in ${listPlaces(samePlace)}, outside the user's country, and the repost gives no location.`, sameTitle);
  }
  const candidates = local.length ? local : samePlace;
  const official = candidates[0]!;
  // Picking one of several cities would be a guess, and a wrong one links the user to another job.
  if (candidates.some((job) => places(job.location, country).join() !== places(official.location, country).join())) {
    return notFound(`The board has this title in several places (${listPlaces(candidates)}), and the repost does not say which. Use the board's own job instead.`, sameTitle);
  }
  return confirmed(repost, official, board, context, sameTitle);
}

/** The repost keeps its ID but takes everything else from the official job, including the text that quotes are checked against. */
function confirmed(repost: Job, official: SourceJob, board: Board, { registry, state }: ToolContext, sameTitle: SourceJob[] = [official]): Match {
  const twin = registry.findByUrl(official.url);
  const hadVerdict = registry.doors().some((door) => door.jobId === repost.id);
  const updated = registry.update(repost.id, {
    title: official.title,
    company: official.company || board.company || repost.company,
    location: official.location || repost.location,
    url: official.url,
    source: official.source,
    date: official.date,
    pay: official.pay,
    snippet: undefined,
    text: official.text,
    ref: official.ref,
    trust: "confirmed",
  });

  // The AI may have read the same text already, under the ID of the official job.
  if (twin && hasRead({ ...updated, id: twin.id }, state)) state.read.set(repost.id, updated.text);
  const sawOfficialText = hasRead(updated, state);
  const lostVerdict = hadVerdict && !registry.doors().some((door) => door.jobId === repost.id);
  state.rejectedQuotes.delete(repost.id);

  const merged = twin && twin.id !== repost.id ? ` ${twin.id} was the same job and is now ${repost.id}.` : "";
  const removed = lostVerdict ? " The official text is different, so the earlier verdict was removed." : "";
  const next = sawOfficialText ? "" : `${removed} Call read_job for ${repost.id} to read the official text, then check_door.`;
  return {
    answer: { job_id: repost.id, result: "confirmed", detail: `${repost.id} is on the company's own board.${merged}${next}` },
    official,
    sameTitle,
  };
}

/** Some web results give the website, such as LinkedIn, in place of the company. That says nothing about the employer. */
function statesCompany(repost: Job): boolean {
  const stated = words(repost.company).join("");
  return stated !== "" && !websiteName(repost.url)?.split(".").includes(stated);
}

/** "Acme Pay" and "AcmePay Technologies" are one company. "Meta" and "Metabase" are not. */
function isOtherCompany(repost: Job, board: Board): boolean {
  const stated = words(repost.company);
  const actual = words(board.company);
  return !actual.length || (!startsWithName(stated, actual) && !startsWithName(actual, stated));
}

const LEGAL_WORDS = new Set(["inc", "ltd", "limited", "pvt", "private", "llc", "llp", "gmbh", "corp", "corporation"]);

/** A matching title alone proves nothing: every company has a "Data Analyst". */
function mentionsCompany(repost: Job, board: Board): boolean {
  const name = words(board.company).filter((word) => !LEGAL_WORDS.has(word));
  if (!name.length) return false;
  const link = URL.canParse(repost.url) ? new URL(repost.url) : undefined;
  return [repost.title, repost.snippet, repost.text, link?.hostname, link?.pathname].some((part) => {
    const list = words(part ?? "");
    return list.some((_, index) => startsWithName(list.slice(index, index + name.length + 2), name));
  });
}

function startsWithName(longer: string[], name: string[]): boolean {
  return longer.some((_, index) => longer.slice(0, index + 1).join("") === name.join(""));
}

/** Words that sites add around a job title. "Senior", "II" or "Intern" are not here: they make it another job. */
const SMALL_WORDS = new Set(["a", "an", "the", "at", "in", "for", "of", "and", "is", "hiring", "job", "jobs", "opening", "openings", "vacancy", "careers", "urgent", "apply", "now", "role", "position", "remote", "hybrid", "onsite"]);
const SMALL_PHRASES = ["job application for", "work from home", "full time", "on site", "all genders"].map((phrase) => phrase.split(" "));

const SAME_WORD: Record<string, string> = {
  sr: "senior", jr: "junior", mgr: "manager", i: "1", ii: "2", iii: "3", iv: "4",
  bangalore: "bengaluru", gurgaon: "gurugram", bombay: "mumbai",
};

function isSameTitle(repost: Job, official: SourceJob, board: Board, country: string): boolean {
  const website = websiteName(repost.url);
  const extras = [
    ...SMALL_PHRASES,
    ...[repost.company, board.company, official.company, country, website ?? "", website?.split(".").at(-2) ?? ""].map(words),
    ...[...places(repost.location, country), ...places(official.location, country)].map(words),
  ].sort((a, b) => b.length - a.length);
  const key = titleKey(repost.title, extras);
  return key !== "" && key === titleKey(official.title, extras);
}

/** The words that say what the job is, in a fixed order. */
function titleKey(title: string, extras: string[][]): string {
  let rest = words(title);
  for (const extra of extras) rest = withoutPhrase(rest, extra);
  const meaningful = rest.filter((word) => !SMALL_WORDS.has(word) && !/^[a-z]{0,3}\d{5,}$/.test(word));
  return [...new Set(meaningful)].sort().join(" ");
}

/** Removes a phrase only where all its words stand together, so "New York" does not remove "New" from a title. */
function withoutPhrase(list: string[], phrase: string[]): string[] {
  if (!phrase.length) return list;
  const result: string[] = [];
  for (let at = 0; at < list.length; ) {
    if (phrase.every((word, offset) => list[at + offset] === word)) at += phrase.length;
    else result.push(list[at++]!);
  }
  return result;
}

const NOT_A_PLACE = new Set(["remote", "hybrid", "onsite", "office", "anywhere", "worldwide", "wfh"]);
const SAME_PLACE: Record<string, string> = { in: "india", us: "united states", usa: "united states", uk: "united kingdom" };

/** The named places in a location. The country is left out when something more exact is known. */
function places(location: string, country: string): string[] {
  const named = location
    .split(/[,;/|()]|\s[-–—]\s|\s(?:or|and)\s/i)
    .map((part) => words(part).filter((word) => !NOT_A_PLACE.has(word)).join(" "))
    .map((place) => (Object.hasOwn(SAME_PLACE, place) ? SAME_PLACE[place]! : place))
    .filter(Boolean);
  const exact = named.filter((place) => place !== country);
  return exact.length ? exact : named;
}

function placesAgree(a: string, b: string, country: string): boolean {
  if (!a.trim() || !b.trim()) return true;
  const [first, second] = [places(a, country), places(b, country)];
  const isRemote = (location: string) => /\b(remote|anywhere|worldwide|wfh|work from home)\b/i.test(location);
  if (!first.length || !second.length) return isRemote(a) === isRemote(b);
  if (first[0] === country || second[0] === country) return true;
  return second.includes(first[0]!) || first.includes(second[0]!);
}

function listPlaces(jobs: SourceJob[]): string {
  return [...new Set(jobs.map((job) => shorten(job.location, 60) || "an unknown place"))].slice(0, 5).join("; ");
}

function countryName(code: string): string {
  try {
    return new Intl.DisplayNames("en", { type: "region" }).of(code)?.toLowerCase() ?? "";
  } catch {
    return "";
  }
}

/** Lower-case words without accents, punctuation or "(m/f/d)". Keeps the signs in C++ and C#. */
function words(text: string): string[] {
  const plain = text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/\b[mfwdx](?:\s*\/\s*[mfwdx])+\b/g, " ");
  return (plain.match(/[\p{L}\p{N}+#]+/gu) ?? []).map((word) => (Object.hasOwn(SAME_WORD, word) ? SAME_WORD[word]! : word));
}

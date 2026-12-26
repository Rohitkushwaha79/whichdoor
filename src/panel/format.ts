// Turns data into the words shown in the panel. Pure functions only, so they are easy to test.
import { filterTexts } from "../jobs/filters.ts";
import { unopenedJobs } from "../jobs/unopened.ts";
import { hasSkills } from "../tools/count-doors.ts";
import type { BlockerType, Door, Job, Profile, Run, Step, Trust, Verdict } from "../types.ts";

export const TRUST_TEXT: Record<Trust, string> = {
  official: "Official board",
  confirmed: "Confirmed on company's board",
  unconfirmed: "Couldn't confirm with the company",
};

export const BLOCKER_TEXT: Record<BlockerType, string> = {
  experience: "Experience",
  skill: "Skill",
  degree: "Degree",
  location: "Location",
  language: "Language",
  other: "Other",
};

const DAY_MS = 86_400_000;

/** "Posted 9 days ago". Empty when the date is missing or makes no sense. */
export function dateText(date: Job["date"], now = Date.now()): string {
  if (!date) return "";
  const days = Math.floor((now - Date.parse(date.value)) / DAY_MS);
  if (Number.isNaN(days) || days < -1) return "";
  return `${date.kind === "posted" ? "Posted" : "Updated"} ${daysAgo(days)}`;
}

function daysAgo(days: number): string {
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 60) return `${days} days ago`;
  if (days < 730) return `${Math.round(days / 30.4)} months ago`;
  return `${Math.floor(days / 365)} years ago`;
}

/** The address, only when it is a real https link. Anything else is not shown as a link. */
export function safeLink(url: string): string | null {
  try {
    return new URL(url).protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}

export function count(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

export function countDoors(doors: Door[]): Record<Verdict, number> {
  const counts = { open: 0, closed: 0, unsure: 0 };
  for (const door of doors) counts[door.verdict]++;
  return counts;
}

/** The skills between the user and a closed door, when nothing else blocks it and there are three at most. */
export function missingSkills(door: Door): string[] {
  if (door.verdict !== "closed" || door.blockers.some((blocker) => blocker.type !== "skill")) return [];
  const skills = [...new Set(door.blockers.map((blocker) => blocker.needs))];
  return skills.length <= 3 ? skills : [];
}

export function countsText(doors: Door[]): string {
  const { open, closed, unsure } = countDoors(doors);
  return `${open} open, ${closed} closed, ${unsure} unsure`;
}

export function duration(ms: number): string {
  if (ms < 100) return "under 0.1 s";
  if (ms < 9_950) return `${(ms / 1000).toFixed(1)} s`;
  const seconds = Math.round(ms / 1000);
  return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

export function clock(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export function splitSkills(value: string): string[] {
  const seen = new Set<string>();
  return value.split(/[,;\n]/).map((skill) => skill.trim()).filter((skill) => {
    const key = skill.toLowerCase();
    return skill !== "" && !seen.has(key) && Boolean(seen.add(key));
  });
}

export function countryName(code: string): string {
  try {
    return new Intl.DisplayNames(["en"], { type: "region" }).of(code) ?? code;
  } catch {
    return code;
  }
}

export function profileText(profile: Profile): string {
  const place = [countryName(profile.country), profile.place].filter(Boolean).join(", ");
  return [profile.skills.join(", "), count(profile.years, "year"), place, ...filterTexts(profile.filters)].filter(Boolean).join(" · ");
}

/** "learn SQL" becomes "What if I learn SQL?" */
export function whatIfQuestion(value: string): string {
  const words = value.trim().replace(/[?.\s]+$/, "");
  return /^what if\b/i.test(words) ? `${words}?` : `What if I ${words.replace(/^i\s+/i, "")}?`;
}

/** Removes the Markdown marks that models add, because the panel shows plain text. */
export function plainText(markdown: string): string {
  return markdown
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\s*[*-]\s+/gm, "• ")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/\n\s*\n/g, "\n")
    .trim();
}

export function logFileName(run: Run): string {
  return `whichdoor-log-${run.startedAt.slice(0, 16).replace("T", "-").replace(":", "")}.md`;
}

// ---------- Steps ----------

type Fields = Record<string, unknown>;
const fieldsOf = (value: unknown): Fields => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Fields) : {});

const INPUT_LABELS: Record<string, string> = {
  job_id: "Job",
  confirm_job_id: "Confirm",
  title_filter: "Title has",
  what_if_skills: "If you had",
};

export interface Fact { label: string; value: string }

/** The input as short labelled lines. "why" is left out because the card shows it above. */
export function inputFacts(input: unknown, jobs: Job[]): Fact[] {
  return Object.entries(fieldsOf(input))
    .filter(([name, value]) => name !== "why" && value !== "" && value != null && !(Array.isArray(value) && !value.length))
    .map(([name, value]) => ({
      label: INPUT_LABELS[name] ?? name.replace(/_/g, " ").replace(/^./, (letter) => letter.toUpperCase()),
      value: /job_id$/.test(name) ? jobName(String(value), jobs) : inputValue(value),
    }));
}

function inputValue(value: unknown): string {
  if (Array.isArray(value)) return value.map(inputValue).join(", ");
  const { needs } = fieldsOf(value); // a blocker
  if (typeof needs === "string") return needs;
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

function jobName(id: string, jobs: Job[]): string {
  const job = jobs.find((candidate) => candidate.id === id);
  return job ? `${id}, ${[job.title, job.company].filter(Boolean).join(" at ")}` : id;
}

/** One line that says what a step achieved. The full result is always available below it. */
export function resultText(step: Step, jobs: Job[]): string {
  if (!step.result.ok) return step.result.error.message;
  const data = fieldsOf(step.result.data);
  const input = fieldsOf(step.input);
  const found = Array.isArray(data.jobs) ? data.jobs.length : undefined;

  switch (step.tool) {
    case "search_jobs":
    case "search_web":
      if (found === undefined) break;
      return typeof data.total === "number" && data.total > found
        ? `Found ${data.total.toLocaleString("en")} jobs and looked at the first ${found}`
        : `Found ${count(found, "job")}`;
    case "find_company_jobs": {
      const confirmation = fieldsOf(data.confirmation).result;
      if (confirmation === "confirmed") return "Confirmed: this job is on the company's own board";
      if (confirmation !== undefined) return "This job was not found on the company's own board";
      if (found !== undefined) return `Found ${count(found, "suitable job")} on the company's own board`;
      break;
    }
    case "read_job":
      return `Read ${jobName(String(input.job_id), jobs).replace(/^J\d+, /, "")}`;
    case "check_door":
      return data.recorded === "unsure" ? "Recorded as unsure" : `Quote found in the posting. Recorded as ${data.recorded ?? input.verdict}`;
    case "count_doors": {
      const now = `${data.open ?? 0} open, ${data.closed ?? 0} closed, ${data.unsure ?? 0} unsure`;
      const opened = newlyOpened(step);
      if (!opened) return now;
      return `${now}. ${opened.length ? `${count(opened.length, "more door")} would open` : "No more doors would open"}`;
    }
  }
  return step.result.note ?? "Done";
}

/** The IDs of the doors a "what if" count says would open. Null when the step did not ask "what if". */
function newlyOpened(step: Step): string[] | null {
  if (step.tool !== "count_doors" || !step.result.ok) return null;
  const { newly_opened: opened } = fieldsOf(fieldsOf(step.result.data).what_if);
  return Array.isArray(opened) ? opened.map((job) => String(fieldsOf(job).id)) : null;
}

/** True when every job came from Himalayas because no web search was available. */
export function usedOneSite({ kind, jobs, tools }: Pick<Run, "kind" | "jobs" | "tools">): boolean {
  return kind !== "whatif" && jobs.length > 0 && jobs.every((job) => job.source === "himalayas") && !tools.some((tool) => tool.name === "search_web");
}

/** Whether a new run can go on from this one. */
export function canCheckMore(run: Pick<Run, "jobs" | "doors" | "steps" | "kind" | "profile">): boolean {
  if (!run.doors.length || !unopenedJobs(run).length) return false;
  // After "I know this", old doors were judged without the new skill. A new search is the honest next step.
  const outdated = run.kind === "whatif" && run.doors.some(({ blockers }) => blockers.some(({ type, needs }) => type === "skill" && hasSkills(needs, run.profile.skills)));
  return !outdated;
}

/** What a "what if" run found. The answer comes from the tool's result, never from the AI's wording. */
export function whatIfResult(run: Pick<Run, "steps">): { skills: string[]; opens: Set<string> } {
  const step = run.steps.findLast((candidate) => newlyOpened(candidate) !== null);
  if (!step) return { skills: [], opens: new Set() };
  const skills = fieldsOf(step.input).what_if_skills;
  return { skills: Array.isArray(skills) ? skills.map(String) : [], opens: new Set(newlyOpened(step)) };
}

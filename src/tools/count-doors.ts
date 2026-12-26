import type { JobRegistry } from "../jobs/registry.ts";
import type { Blocker, BlockerType, Door } from "../types.ts";
import type { RunState, Tool } from "./index.ts";
import { fail, WHY } from "./validate.ts";

export const countDoors: Tool = {
  name: "count_doors",
  description:
    "Count open, closed and unsure doors. With what_if_skills, also list which closed doors would open if the user had those skills. Always use this for numbers.",
  parameters: {
    type: "object",
    properties: {
      why: WHY,
      what_if_skills: { type: "array", items: { type: "string", description: "One skill." }, description: "Optional skills to add, such as ['SQL']." },
    },
    required: ["why"],
  },
  example: { why: "Get the final numbers.", what_if_skills: ["SQL"] },
  dependsOnState: true,

  run(input, { registry, profile, state }) {
    const skills = (input["what_if_skills"] as string[] | undefined) ?? [];
    const doors = registry.doors();
    const waiting = notJudged(registry, state);
    if (!doors.length) {
      return fail("nothing_checked", "No doors have been checked yet.", waiting.length ? `Record ${waiting.join(", ")} with check_door first.` : "Use read_job and check_door first.");
    }

    const closed = doors.filter((door) => door.verdict === "closed");
    const counts = {
      checked: doors.length,
      open: doors.filter((door) => door.verdict === "open").length,
      closed: closed.length,
      unsure: doors.filter((door) => door.verdict === "unsure").length,
      closed_because_of: countByType(closed.map((door) => door.blockers)),
    };
    if (!skills.length) {
      if (!waiting.length) return { ok: true, data: counts };
      return {
        ok: true,
        data: { ...counts, not_judged: waiting },
        note: `${waiting.join(", ")} ${waiting.length === 1 ? "has" : "have"} no verdict yet. Record each one with check_door before you finish, then count again.`,
      };
    }
    return { ok: true, data: { ...counts, what_if: whatIf(closed, skills, profile.skills, registry) } };
  },
};

/** Jobs the AI opened, or the user pasted, that would otherwise be forgotten without a word. */
export function notJudged(registry: JobRegistry, { opened, read }: RunState): string[] {
  const judged = new Set(registry.doors().map((door) => door.jobId));
  // An opened job may since have been merged into another one, so its current ID is looked up.
  const openedIds = new Set([...opened, ...read.keys()].map((id) => registry.get(id)?.id));
  return registry.jobs()
    .filter((job) => (openedIds.has(job.id) || job.source === "pasted") && !judged.has(job.id))
    .map((job) => job.id);
}

function whatIf(closed: Door[], added: string[], current: string[], registry: JobRegistry) {
  const results = closed.map((door) => ({
    door,
    remaining: door.blockers.filter((blocker) => blocker.type !== "skill" || !hasSkills(blocker.needs, [...current, ...added])),
  }));
  const opened = results.filter(({ remaining }) => !remaining.length);
  const stillClosed = results.filter(({ remaining }) => remaining.length);
  const name = ({ jobId }: Door) => {
    const job = registry.get(jobId);
    return { id: jobId, title: job?.title, company: job?.company || undefined };
  };
  return {
    skills_added: added,
    would_open: opened.length,
    newly_opened: opened.map(({ door }) => name(door)),
    stay_closed: stillClosed.length,
    still_blocked_by: countByType(stillClosed.map(({ remaining }) => remaining)),
    still_closed: stillClosed.map(({ door, remaining }) => ({ ...name(door), still_needs: remaining.map(({ needs }) => needs) })),
  };
}

/** Counts doors, not blockers: a door that needs two skills counts once under "skill". */
function countByType(blockersPerDoor: Blocker[][]): Partial<Record<BlockerType, number>> {
  const counts: Partial<Record<BlockerType, number>> = {};
  for (const blockers of blockersPerDoor) {
    for (const type of new Set(blockers.map((blocker) => blocker.type))) counts[type] = (counts[type] ?? 0) + 1;
  }
  return counts;
}

/**
 * Whether the skills cover everything in `needs`. "SQL and Tableau" needs both; "Tableau, Power BI or Looker" needs one.
 * Names must match in full, so SQL never covers MySQL. When in doubt the door stays closed.
 */
export function hasSkills(needs: string, skills: string[]): boolean {
  // One-letter parts are dropped: "R&D" and "A/B testing" do not grant R or A. A skill listed as just "R" still counts.
  const known = new Set(skills.flatMap((skill) => [skillKey(skill), ...splitAll(skill).map(skillKey).filter((key) => key.length > 1)]));
  known.delete("");
  // The whole name first, because some names contain a separator, such as CI/CD.
  if (known.has(skillKey(needs))) return true;
  const parts = splitAll(needs);
  const isChoice = /\bor\b/i.test(needs) && !/\band\b(?!\s*\/\s*or\b)|[&;]|\s\+\s/i.test(needs);
  if (isChoice) return parts.flatMap(splitChoice).some((option) => known.has(skillKey(option)));
  return parts.length > 0 && parts.every((part) => splitChoice(part).some((option) => known.has(skillKey(option))));
}

function splitAll(text: string): string[] {
  return text.replace(/\band\s*\/\s*or\b/gi, "or").split(/[,;/&]|\s\+\s|\s+and\s+/i).filter((part) => skillKey(part));
}

function splitChoice(text: string): string[] {
  return text.split(/(?:^|\s+)or\s+/i);
}

/** Words that say how well or how, not what. "Strong SQL" and "SQL queries" both mean SQL. */
const FILLER = new RegExp(`\\b(?:${[
  "microsoft|ms|a|an|the|of|in|with|using|for|to",
  "strong|good|great|excellent|solid|deep|in-depth|basic|intermediate|advanced|expert|expertise|proven|practical|hands[- ]on|working|fluent|proficient|proficiency",
  "skills?|skilled|knowledge|experience|familiarity|familiar|understanding|ability|programming|coding|languages?|queries",
].join("|")})\\b`, "g");

const SAME_SKILL: Record<string, string> = {
  js: "javascript", ts: "typescript", reactjs: "react", nodejs: "node", vuejs: "vue", golang: "go",
  postgres: "postgresql", k8s: "kubernetes", amazonwebservices: "aws", ml: "machinelearning",
};

/** "MS Excel", "Microsoft Excel" and "excel skills" are one skill; "Power BI" and "PowerBI" too. */
export function skillKey(skill: string): string {
  const key = skill.toLowerCase().replace(FILLER, " ").replace(/[^\p{L}\p{M}\p{N}+#]/gu, "");
  return Object.hasOwn(SAME_SKILL, key) ? SAME_SKILL[key]! : key;
}

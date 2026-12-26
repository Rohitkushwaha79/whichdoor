import { readFilters } from "./jobs/filters.ts";
import type { ModelId, Profile, Run, Settings } from "./types.ts";

// The version is part of each key, so a later release can change a shape without misreading old data.
const KEYS = { settings: "v1:settings", profile: "v1:profile", runs: "v1:runs" } as const;
const MAX_RUNS = 20;
const TEXT_LIFETIME_MS = 24 * 60 * 60_000;
const MODEL_IDS: readonly ModelId[] = ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "z-ai/glm-5.3:free"];

type Fields = Record<string, unknown>;
const isObject = (value: unknown): value is Fields => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): string => (typeof value === "string" ? value : "");

export async function loadSettings(): Promise<Settings> {
  const saved = await read(KEYS.settings);
  const fields = isObject(saved) ? saved : {};
  return {
    model: MODEL_IDS.find((id) => id === fields.model) ?? "gemini-3.5-flash-lite",
    geminiKey: text(fields.geminiKey),
    openrouterKey: text(fields.openrouterKey),
    tavilyKey: text(fields.tavilyKey),
    serperKey: text(fields.serperKey),
  };
}

export async function saveSettings(settings: Settings): Promise<void> {
  await chrome.storage.local.set({ [KEYS.settings]: settings });
}

/** Null when there is no usable saved profile. */
export async function loadProfile(): Promise<Profile | null> {
  const saved = await read(KEYS.profile);
  if (!isObject(saved) || !Array.isArray(saved.skills) || typeof saved.years !== "number" || !Number.isFinite(saved.years)) return null;
  const filters = readFilters(saved.filters);
  return {
    skills: saved.skills.filter((skill) => typeof skill === "string"),
    years: saved.years,
    role: text(saved.role),
    country: text(saved.country) || "IN",
    ...(text(saved.place) && { place: text(saved.place) }),
    ...(text(saved.education) && { education: text(saved.education) }),
    ...(text(saved.languages) && { languages: text(saved.languages) }),
    ...(filters && { filters }),
  };
}

export async function saveProfile(profile: Profile): Promise<void> {
  await chrome.storage.local.set({ [KEYS.profile]: profile });
}

/** Newest first. Damaged entries are skipped, and job texts older than a day are deleted. */
export async function loadRuns(): Promise<Run[]> {
  return inOrder(async () => {
    const saved = await read(KEYS.runs);
    const usable = (Array.isArray(saved) ? saved : []).filter(isRun);
    const runs = usable.map((run) => (isRecent(run) ? run : withoutTexts(run)));
    if (runs.some((run, i) => run !== usable[i])) await chrome.storage.local.set({ [KEYS.runs]: runs });
    return runs;
  });
}

/**
 * Saves a finished run. Returns false when even this run alone does not fit,
 * so the panel can say so while keeping the run on screen.
 */
export async function saveRun(run: Run): Promise<boolean> {
  return inOrder(async () => {
    const saved = await read(KEYS.runs);
    const others = (Array.isArray(saved) ? saved : []).filter(isRun).filter((other) => other.id !== run.id);
    let runs = [run, ...others].slice(0, MAX_RUNS);
    if (await fits(runs)) return true;

    // Storage is full. Job texts are the largest part, and only the newest run needs them for "what if".
    runs = runs.map((other, i) => (i === 0 ? other : withoutTexts(other)));
    if (await fits(runs)) return true;
    while (runs.length > 1) {
      runs = runs.slice(0, -1);
      if (await fits(runs)) return true;
    }
    return (await fits([withoutUncheckedTexts(run)])) || (await fits([withoutTexts(run)]));
  });
}

export async function clearAll(): Promise<void> {
  await inOrder(() => chrome.storage.local.clear());
}

// ---------- Helpers ----------

/**
 * Saving a run reads, changes and writes the same list. The lock is shared by the side panel and the full tab,
 * so two saves at the same moment can't lose a run.
 */
async function inOrder<T>(task: () => Promise<T>): Promise<T> {
  return navigator.locks.request("whichdoor-storage", task);
}

async function read(key: string): Promise<unknown> {
  try {
    return (await chrome.storage.local.get(key))[key];
  } catch {
    return undefined; // unreadable data is treated as no data, so the panel still opens
  }
}

async function fits(runs: Run[]): Promise<boolean> {
  try {
    await chrome.storage.local.set({ [KEYS.runs]: runs });
    return true;
  } catch {
    return false;
  }
}

/** Checks everything the panel and the log read without a second look. */
function isRun(value: unknown): value is Run {
  return isObject(value)
    && [value.id, value.startedAt, value.summary, value.goal, value.model].every((field) => typeof field === "string")
    && !Number.isNaN(Date.parse(text(value.startedAt)))
    && isObject(value.profile) && Array.isArray(value.profile.skills)
    && [value.messages, value.tools].every(Array.isArray)
    && Array.isArray(value.steps) && value.steps.every((step) => isObject(step) && isObject(step.result))
    && Array.isArray(value.jobs) && value.jobs.every((job) => isObject(job) && typeof job.id === "string")
    && Array.isArray(value.doors) && value.doors.every((door) => isObject(door) && Array.isArray(door.blockers));
}

function isRecent(run: Run): boolean {
  return Date.now() - Date.parse(run.startedAt) < TEXT_LIFETIME_MS;
}

function withoutTexts(run: Run, keep: (jobId: string) => boolean = () => false): Run {
  if (!run.jobs.some((job) => job.text !== undefined && !keep(job.id))) return run;
  return {
    ...run,
    jobs: run.jobs.map((job) => {
      if (keep(job.id)) return job;
      const { text: _dropped, ...rest } = job;
      return rest;
    }),
  };
}

function withoutUncheckedTexts(run: Run): Run {
  const checked = new Set(run.doors.map((door) => door.jobId));
  return withoutTexts(run, (id) => checked.has(id));
}

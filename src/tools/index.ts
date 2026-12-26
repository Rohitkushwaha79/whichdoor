import { LIMITS } from "../config.ts";
import type { JobRegistry } from "../jobs/registry.ts";
import { SourceError } from "../types.ts";
import type { JobSources, Profile, Toolbox, ToolResult } from "../types.ts";
import { checkDoor } from "./check-door.ts";
import { countDoors, notJudged } from "./count-doors.ts";
import { findCompanyJobs } from "./find-company-jobs.ts";
import { readJob } from "./read-job.ts";
import { searchJobs } from "./search-jobs.ts";
import { searchWeb } from "./search-web.ts";
import { fail, validateInput } from "./validate.ts";
import type { Schema } from "./validate.ts";

/** What a tool can use while it runs. */
export interface ToolContext {
  sources: JobSources;
  registry: JobRegistry;
  profile: Profile;
  state: RunState;
  /** Aborted by the user or by the time limit. */
  signal: AbortSignal;
}

/** What the tools remember during one run. All values are job IDs. */
export interface RunState {
  /** Every posting opened in this run. Counts towards LIMITS.maxReads. */
  opened: Set<string>;
  /** The text the AI has seen for each posting. If the posting's text changes, it no longer counts as read. */
  read: Map<string, string | undefined>;
  /** Rejected check_door calls for each job. */
  rejectedQuotes: Map<string, number>;
  /** Judgements that check_door has already asked the AI about, and how often it asked for each job. */
  questioned: Set<string>;
  questionRounds: Map<string, number>;
  /** Jobs whose skipped lines were already pointed out once by check_door. */
  shownLines: Set<string>;
  /** Whether read_job has already pointed to unread web search results. */
  shownWeb: boolean;
}

export interface Tool {
  name: string;
  description: string;
  parameters: Schema;
  /** A correct call, shown to the AI when its input is invalid. */
  example: Record<string, unknown>;
  /** The answer changes as the run goes on, so a repeated call must run again. */
  dependsOnState?: boolean;
  /** `input` has already been validated against `parameters`. */
  run(input: Record<string, unknown>, context: ToolContext): ToolResult | Promise<ToolResult>;
}

const TOOLS: Tool[] = [searchJobs, searchWeb, findCompanyJobs, readJob, checkDoor, countDoors];

/** Failures that may be gone on the next try, or once more jobs are known. */
const WORTH_RETRYING = new Set(["timeout", "source_down", "rate_limited", "tool_failed", "unknown_job"]);

const REPEATED = "You already made this exact call, so this is the saved result. Try something different.";

export function createToolbox({ sources, registry, profile }: { sources: JobSources; registry: JobRegistry; profile: Profile }): Toolbox {
  // search_jobs lists remote jobs only, so it cannot help someone who wants an office.
  const isUseful = (tool: Tool) => (tool !== searchWeb || sources.canSearchWeb) && (tool !== searchJobs || profile.filters?.workplace !== "office");
  const tools = new Map(TOOLS.filter(isUseful).map((tool) => [tool.name, tool]));
  const saved = new Map<string, ToolResult>();
  const state: RunState = {
    opened: new Set(),
    // Verdicts loaded from an earlier run were checked against text that was read then.
    read: new Map(registry.doors().map(({ jobId }) => [jobId, registry.get(jobId)?.text])),
    rejectedQuotes: new Map(),
    questioned: new Set(),
    questionRounds: new Map(),
    shownLines: new Set(),
    // A run that goes on from an earlier one has been told already.
    shownWeb: registry.doors().length > 0,
  };

  return {
    definitions: [...tools.values()].map(({ name, description, parameters }) => ({ name, description, parameters: { ...parameters } })),

    async run(name, input, signal) {
      signal.throwIfAborted();
      const tool = tools.get(name);
      if (!tool) return fail("unknown_tool", `There is no tool called "${name}".`, `Use one of these tools: ${[...tools.keys()].join(", ")}.`);

      const checked = validateInput(tool.parameters, input);
      if (!checked.ok) {
        return fail("invalid_input", checked.problems.join(" "), `Correct the input and call ${name} again. Example: ${JSON.stringify(tool.example)}`);
      }

      const { why: _why, ...rest } = checked.value;
      const key = `${name} ${JSON.stringify(rest).toLowerCase()}`;
      const earlier = saved.get(key);
      if (earlier) return markRepeated(earlier);

      const result = await runSafely(tool, checked.value, { sources, registry, profile, state }, signal);
      const canChange = tool.dependsOnState || (!result.ok && WORTH_RETRYING.has(result.error.code));
      if (!canChange) saved.set(key, result);
      return result;
    },

    unfinished() {
      const waiting = notJudged(registry, state).filter((id) => state.opened.has(id));
      return waiting.length ? `You read ${waiting.join(", ")} but recorded no verdict. Call check_door for each of them, then count_doors, and then write the final summary again.` : undefined;
    },
  };
}

/** Turns every failure into a result the AI can act on. Only the user's own abort is thrown. */
async function runSafely(tool: Tool, input: Record<string, unknown>, context: Omit<ToolContext, "signal">, userSignal: AbortSignal): Promise<ToolResult> {
  const timer = AbortSignal.timeout(LIMITS.toolMs);
  const signal = AbortSignal.any([userSignal, timer]);
  try {
    return await untilAborted(async () => tool.run(input, { ...context, signal }), signal);
  } catch (error) {
    if (userSignal.aborted) throw userSignal.reason;
    if (timer.aborted) {
      return fail("timeout", `${tool.name} took longer than ${LIMITS.toolMs / 1000} seconds and was cancelled.`, "Try once more, or use a different tool or search.");
    }
    if (error instanceof SourceError) return explainSourceError(error);
    const detail = error instanceof Error ? error.message.replace(/\bhttps?:\S+/gi, "[link]") : "unknown problem";
    return fail("tool_failed", `${tool.name} failed unexpectedly: ${detail}`, "Use a different tool, or continue with the jobs you already have.");
  }
}

/** Stops waiting as soon as the signal aborts, even if a source ignores the signal. */
function untilAborted<T>(work: () => Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    work().then(resolve, reject);
  });
}

/** Uses our own wording: a source's message may contain a link, and it does not say what to do next. */
function explainSourceError({ code }: SourceError): ToolResult {
  switch (code) {
    case "not_found":
      return fail(code, "The source has no such posting. It may have been taken down.", "Choose another job from your results, or search again.");
    case "rate_limited":
      return fail(code, "This source is getting too many requests right now.", "Do not repeat this call straight away. Use another tool, or continue with the jobs you already have.");
    case "quota_reached":
      return fail(code, "The web search allowance has been used up.", "Continue with search_jobs and find_company_jobs.");
    case "bad_key":
      return fail(code, "The web search service did not accept the user's key.", "Do not use search_web again in this run. Continue with search_jobs and find_company_jobs.");
    case "cannot_read_page":
      return fail(code, "The full text of this page cannot be read.", "Use find_company_jobs to look for this job on the company's own board.");
    case "source_down":
      return fail(code, "This job source is not responding.", "Use another tool or another company. You can try this one again later.");
  }
}

function markRepeated(result: ToolResult): ToolResult {
  if (result.ok) return { ...result, note: result.note ? `${REPEATED} ${result.note}` : REPEATED };
  return { ok: false, error: { ...result.error, hint: `${REPEATED} ${result.error.hint}` } };
}

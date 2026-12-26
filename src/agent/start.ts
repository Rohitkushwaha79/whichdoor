import { LIMITS } from "../config.ts";
import { JobRegistry } from "../jobs/registry.ts";
import { createSources } from "../jobs/sources.ts";
import { unopenedJobs } from "../jobs/unopened.ts";
import { modelChoices } from "../models/index.ts";
import { createToolbox } from "../tools/index.ts";
import type { AgentEvent, Profile, Run, Settings } from "../types.ts";
import { runAgent } from "./loop.ts";
import { buildGoal, buildInstructions, type GoalOptions } from "./prompt.ts";

export interface StartOptions {
  profile: Profile;
  settings: Settings;
  signal: AbortSignal;
  onEvent: (event: AgentEvent) => void;
  /** Text of jobs the user pasted in. */
  pasted?: string[];
  /** A "what if" question about an earlier run. Its verdicts are loaded first. */
  whatIf?: { question: string; previous: Run };
  /** Go on with the jobs that an earlier run found but did not check. Its verdicts are loaded first. */
  more?: { previous: Run };
}

/** The first line of a pasted posting is usually its title. */
function titleOf(text: string): string {
  const line = text.trim().split(/\n|[.:|]\s/)[0]!.trim();
  return line.length >= 4 && line.length <= 90 ? line : "Pasted job";
}

/** A new run has no memory of the earlier one, so its first message says what was done and what is left. */
function whatIsLeft(previous: Run): GoalOptions["more"] {
  const queries = previous.steps.map(({ input }) => (input as { query?: unknown } | null)?.query).filter((query) => typeof query === "string");
  return { checkedIds: previous.doors.map((door) => door.jobId), unopened: unopenedJobs(previous), searches: [...new Set(queries)] };
}

/** Joins the parts of the app and starts one run. The panel and the command line both use this. */
export async function startRun({ profile, settings, signal, onEvent, pasted = [], whatIf, more }: StartOptions): Promise<Run> {
  const started = Date.now();
  const previous = whatIf?.previous ?? more?.previous;
  const registry = previous ? JobRegistry.restore(previous.jobs, previous.doors) : new JobRegistry();
  const pastedIds = pasted.map((text) =>
    registry.add({ title: titleOf(text), company: "", location: "", url: "", source: "pasted", text }, "unconfirmed").id);

  const sources = createSources({ tavilyKey: settings.tavilyKey, serperKey: settings.serperKey });
  const toolbox = createToolbox({ sources, registry, profile });
  const instructions = buildInstructions({ canSearchWeb: sources.canSearchWeb, canSearchRemote: profile.filters?.workplace !== "office" });
  const goal = buildGoal({ profile, pastedIds, question: whatIf?.question, more: more && whatIsLeft(more.previous) });

  const outcome = await runAgent({
    instructions,
    goal,
    toolbox,
    models: modelChoices(settings),
    limits: LIMITS,
    signal,
    onEvent(event) {
      onEvent(event);
      if (event.type === "step_end") onEvent({ type: "doors", jobs: registry.jobs(), doors: registry.doors() });
    },
  });

  return {
    ...outcome,
    id: crypto.randomUUID(),
    kind: whatIf ? "whatif" : more ? "more" : "search",
    startedAt: new Date(started).toISOString(),
    ms: Date.now() - started,
    profile,
    goal,
    instructions,
    tools: toolbox.definitions,
    jobs: registry.jobs(),
    doors: registry.doors(),
  };
}

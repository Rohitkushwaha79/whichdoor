import { LIMITS } from "../config.ts";
import { JobRegistry } from "../jobs/registry.ts";
import { createSources } from "../jobs/sources.ts";
import { modelChoices } from "../models/index.ts";
import { createToolbox } from "../tools/index.ts";
import type { AgentEvent, Profile, Run, Settings } from "../types.ts";
import { runAgent } from "./loop.ts";
import { buildGoal, buildInstructions } from "./prompt.ts";

export interface StartOptions {
  profile: Profile;
  settings: Settings;
  signal: AbortSignal;
  onEvent: (event: AgentEvent) => void;
  /** Text of jobs the user pasted in. */
  pasted?: string[];
  /** A "what if" question about an earlier run. Its verdicts are loaded first. */
  whatIf?: { question: string; previous: Run };
}

/** The first line of a pasted posting is usually its title. */
function titleOf(text: string): string {
  const line = text.trim().split(/\n|[.:|]\s/)[0]!.trim();
  return line.length >= 4 && line.length <= 90 ? line : "Pasted job";
}

/** Joins the parts of the app and starts one run. The panel and the command line both use this. */
export async function startRun({ profile, settings, signal, onEvent, pasted = [], whatIf }: StartOptions): Promise<Run> {
  const started = Date.now();
  const registry = whatIf ? JobRegistry.restore(whatIf.previous.jobs, whatIf.previous.doors) : new JobRegistry();
  const pastedIds = pasted.map((text) =>
    registry.add({ title: titleOf(text), company: "", location: "", url: "", source: "pasted", text }, "unconfirmed").id);

  const sources = createSources({ tavilyKey: settings.tavilyKey, serperKey: settings.serperKey });
  const toolbox = createToolbox({ sources, registry, profile });
  const instructions = buildInstructions({ canSearchWeb: sources.canSearchWeb });
  const goal = buildGoal({ profile, pastedIds, question: whatIf?.question });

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
    kind: whatIf ? "whatif" : "search",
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

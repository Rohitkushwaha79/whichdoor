// Runs the real agent over the labelled postings and compares its verdicts with the labels.
// Run: GEMINI_API_KEY=... node test/eval/run.ts   (after: node test/eval/fetch.ts)
// Options: --model ID  --batch 6  --pause 60 (seconds)  --limit N  --fresh  --report-only
//
// Results are saved after every batch, so a run that hits the free limit continues where it stopped.
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { CACHE, loadLabels, type Posting } from "./fetch.ts";
import { report, score, type Answer, type Label } from "./score.ts";
import type { JobSources, ModelId, Profile } from "../../src/types.ts";

export interface Item { label: Label; text: string }

export interface BatchResult {
  answers: Answer[];
  modelCalls: number;
  tokens: number;
  /** Set when the run should stop here, such as when the free limit is reached. */
  stop?: string;
}

export interface Saved {
  /** Identifies the prompt, tools, model and profile. Answers from different versions are never mixed. */
  version: string;
  modelCalls: number;
  tokens: number;
  answers: (Answer & { textHash: string })[];
}

export interface EvalOptions {
  items: Item[];
  saved: Saved;
  batchSize: number;
  pauseMs: number;
  signal: AbortSignal;
  runBatch(items: Item[]): Promise<BatchResult>;
  save(saved: Saved): Promise<void>;
  log(line: string): void;
}

const hash = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16);

/** Works through every posting that has no answer yet. Knows nothing about models or files, so tests can fake both. */
export async function runEval({ items, saved, batchSize, pauseMs, signal, runBatch, save, log }: EvalOptions): Promise<Saved> {
  const hashes = new Map(items.map((item) => [item.label.id, hash(item.text)]));
  // An answer about an older text of a posting no longer counts.
  let answers = saved.answers.filter((answer) => hashes.get(answer.id) === answer.textHash);
  const answered = new Set(answers.map((answer) => answer.id));
  const waiting = items.filter((item) => !answered.has(item.label.id));
  let current: Saved = { ...saved, answers };
  if (answered.size) log(`Continuing: ${answered.size} already answered, ${waiting.length} left.`);

  for (let start = 0; start < waiting.length && !signal.aborted; start += batchSize) {
    if (start > 0) await pause(pauseMs, signal);
    if (signal.aborted) break;
    const batch = waiting.slice(start, start + batchSize);
    const ids = new Set(batch.map((item) => item.label.id));
    const result = await runBatch(batch);

    answers = [...answers, ...result.answers.filter((answer) => ids.has(answer.id)).map((answer) => ({ ...answer, textHash: hashes.get(answer.id)! }))];
    current = { ...current, answers, modelCalls: current.modelCalls + result.modelCalls, tokens: current.tokens + result.tokens };
    await save(current);
    log(`${answers.length} of ${items.length} answered, ${current.modelCalls} model calls so far.`);
    if (result.stop) {
      log(`Stopped: ${result.stop} Run the same command again later to continue.`);
      break;
    }
  }
  return current;
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
  });
}

/** The person every label was written for. The app has no language field, so it is stated with the education. */
const PROFILE: Profile = {
  skills: ["Python", "Excel"],
  years: 0,
  role: "any job I can get",
  country: "IN",
  place: "any city",
  education: "Bachelor's degree. Speaks English only.",
};

/** Connects to the real agent. Loaded only when needed, so the scoring tests do not depend on the product code. */
async function realAgent(model: ModelId, geminiKey: string, signal: AbortSignal) {
  const [{ LIMITS }, { JobRegistry }, { createToolbox }, { modelChoices }, { runAgent }, prompt] = await Promise.all([
    import("../../src/config.ts"),
    import("../../src/jobs/registry.ts"),
    import("../../src/tools/index.ts"),
    import("../../src/models/index.ts"),
    import("../../src/agent/loop.ts"),
    import("../../src/agent/prompt.ts"),
  ]);
  const models = modelChoices({ model, geminiKey, openrouterKey: "", tavilyKey: "", serperKey: "" });
  const instructions = prompt.buildInstructions({ canSearchWeb: false });

  function prepare(items: Item[]) {
    const registry = new JobRegistry();
    const labelIds = new Map<string, string>();
    const jobIds = items.map(({ label, text }) => {
      const url = label.url || `https://example.com/${label.id}`;
      const source = label.source === "invented" ? "pasted" : label.source;
      const job = registry.add({ title: label.title, company: label.company, location: label.location, url, source, text }, "official");
      labelIds.set(job.id, label.id);
      return job.id;
    });
    // The jobs are already given, as when a user pastes them in. A search finds the same jobs and nothing else.
    const sources: JobSources = {
      canSearchWeb: false,
      searchRemote: async () => ({ total: registry.jobs().length, jobs: registry.jobs() }),
      findBoard: async () => null,
      searchWeb: async () => ({ provider: "tavily", jobs: [] }),
      readText: async (job) => job.text ?? "",
      isInCountry: () => true,
    };
    const toolbox = createToolbox({ sources, registry, profile: PROFILE });
    return { registry, labelIds, toolbox, goal: prompt.buildGoal({ profile: PROFILE, pastedIds: jobIds }) };
  }

  const version = hash(JSON.stringify([models.map((choice) => choice.id), instructions, prepare([]).toolbox.definitions, PROFILE]));

  async function runBatch(items: Item[]): Promise<BatchResult> {
    const { registry, labelIds, toolbox, goal } = prepare(items);
    const outcome = await runAgent({
      instructions, goal, toolbox, models, limits: LIMITS, signal,
      onEvent(event) {
        if (event.type === "notice") console.log(`  ${event.text}`);
        if (event.type === "step_end") console.log(`  ${event.step.tool} ${event.step.result.ok ? "ok" : event.step.result.error.code}`);
      },
    });
    return {
      answers: registry.doors().map((door) => ({
        id: labelIds.get(door.jobId)!,
        verdict: door.verdict,
        why: door.why,
        quotes: [door.quote, ...door.blockers.map((blocker) => blocker.quote)].filter((quote): quote is string => Boolean(quote)),
        model: outcome.model,
      })),
      modelCalls: outcome.modelCalls,
      tokens: outcome.usage.inputTokens + outcome.usage.outputTokens,
      stop: outcome.endedBy === "error" || outcome.endedBy === "stopped" ? (outcome.problem ?? "The run was stopped.") : undefined,
    };
  }
  return { version, runBatch };
}

async function loadItems(labels: Label[]): Promise<Item[]> {
  const items: Item[] = [];
  for (const label of labels) {
    if (label.text !== undefined) {
      items.push({ label, text: label.text });
      continue;
    }
    try {
      const posting: Posting = JSON.parse(await readFile(new URL(`${label.id}.json`, CACHE), "utf8"));
      items.push({ label, text: posting.text });
    } catch {
      console.log(`No saved text for ${label.id}. Run: node test/eval/fetch.ts`);
    }
  }
  return items;
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      model: { type: "string", default: "gemini-3.5-flash-lite" },
      batch: { type: "string", default: "6" },
      pause: { type: "string", default: "60" },
      limit: { type: "string" },
      fresh: { type: "boolean", default: false },
      "report-only": { type: "boolean", default: false },
    },
  });
  const batchSize = wholeNumber("batch", values.batch, 1);
  const pauseMs = wholeNumber("pause", values.pause, 0) * 1000;
  const limit = values.limit === undefined ? undefined : wholeNumber("limit", values.limit, 1);
  await mkdir(CACHE, { recursive: true });
  const resultsFile = new URL("./results.json", CACHE);
  const labels = await loadLabels();
  const items = await loadItems(labels);
  const texts = new Map(items.map((item) => [item.label.id, item.text]));

  let saved: Saved | undefined;
  try {
    saved = JSON.parse(await readFile(resultsFile, "utf8"));
  } catch {
    // First run: nothing saved yet.
  }

  if (!values["report-only"]) {
    const geminiKey = process.env.GEMINI_API_KEY;
    if (!geminiKey) throw new Error("Set GEMINI_API_KEY first. See .env.example.");
    const stop = new AbortController();
    process.once("SIGINT", () => stop.abort());

    const agent = await realAgent(values.model as ModelId, geminiKey, stop.signal);
    if (values.fresh || saved?.version !== agent.version) {
      if (saved && !values.fresh) console.log("The prompt, tools, model or profile changed, so earlier answers are not reused.");
      saved = { version: agent.version, modelCalls: 0, tokens: 0, answers: [] };
    }
    saved = await runEval({
      items: items.slice(0, limit), saved, batchSize, pauseMs, signal: stop.signal,
      runBatch: agent.runBatch,
      save: (data) => writeFile(resultsFile, JSON.stringify(data, null, 2)),
      log: console.log,
    });
  }

  if (!saved) throw new Error("There are no saved results yet.");
  const models = [...new Set(saved.answers.map((answer) => answer.model))].join(", ") || "none";
  const note = `Date: ${new Date().toISOString().slice(0, 10)}. Model: ${models}. Model calls: ${saved.modelCalls}. Tokens: ${saved.tokens}.`;
  const text = report(score(labels, saved.answers, texts), note);
  await writeFile(new URL("./report.md", CACHE), text);
  console.log(`\n${text}\nSaved to test/eval/cache/report.md`);
}

function wholeNumber(name: string, value: string, least: number): number {
  const number = Number(value);
  if (!Number.isInteger(number) || number < least) throw new Error(`--${name} must be a whole number, ${least} or more.`);
  return number;
}

if (import.meta.main) {
  main().catch((error) => {
    console.error((error as Error).message);
    process.exitCode = 1;
  });
}

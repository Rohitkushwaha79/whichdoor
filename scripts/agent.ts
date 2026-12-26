// Runs the agent from the command line, with the same startRun the side panel uses.
// Example:
//   node --env-file=.env scripts/agent.ts --role "data analyst" --skills "Python, Excel" --years 0 \
//     --country IN --place remote --what-if "learn SQL" --log logs/01-find-my-doors.md
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { readFilters } from "../src/jobs/filters.ts";
import { startRun } from "../src/agent/start.ts";
import { runToMarkdown } from "../src/log.ts";
import { canCheckMore } from "../src/panel/format.ts";
import type { AgentEvent, Job, ModelId, Profile, Run, Settings, ToolResult } from "../src/types.ts";

const HELP = `Usage: node --env-file=PATH scripts/agent.ts [options]

  --role TEXT           Job to look for, such as "data analyst"
  --goal-company TEXT   Look at one company, such as "Paytm"
  --skills TEXT         Separated by commas, such as "Python, Excel"
  --years NUMBER        Years of experience (default 0)
  --country CODE        Two letters (default IN)
  --place TEXT          Such as "Pune" or "remote"
  --education TEXT      Such as "Bachelor's degree"
  --posted CHOICE       day, week or month
  --workplace CHOICE    remote or office
  --type CHOICE         full-time, part-time, contract or internship
  --level CHOICE        entry, mid or senior
  --paste FILE          Check a job saved in a text file. Can be repeated.
  --more                Then check more of the jobs that were found, like the button in the panel
  --what-if TEXT        Ask after the search, such as "learn SQL"
  --model ID            Default gemini-3.5-flash-lite
  --log FILE            Save the full log
  --more-log FILE       Save the log of --more here (default: next to --log)
  --what-if-log FILE    Save the "what if" log here (default: next to --log)
  --shorten             Shorten long postings in the log. Use it for logs you publish.

Keys come from the environment: GEMINI_API_KEY, OPENROUTER_API_KEY, TAVILY_API_KEY, SERPER_API_KEY.`;

function readOptions() {
  const { values } = parseArgs({
    options: {
      role: { type: "string", default: "" },
      "goal-company": { type: "string" },
      skills: { type: "string", default: "" },
      years: { type: "string", default: "0" },
      country: { type: "string", default: "IN" },
      place: { type: "string" },
      education: { type: "string" },
      posted: { type: "string" },
      workplace: { type: "string" },
      type: { type: "string" },
      level: { type: "string" },
      paste: { type: "string", multiple: true, default: [] },
      more: { type: "boolean", default: false },
      "more-log": { type: "string" },
      "what-if": { type: "string" },
      model: { type: "string", default: "gemini-3.5-flash-lite" },
      log: { type: "string" },
      "what-if-log": { type: "string" },
      shorten: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  if (values.help) return null;

  const company = values["goal-company"]?.trim();
  if (!values.role && !company && values.paste.length === 0) throw new Error("Give a --role, a --goal-company or a file to --paste. Use --help for all options.");
  const years = Number(values.years);
  if (values.years.trim() === "" || !Number.isFinite(years) || years < 0) throw new Error("--years must be a number, 0 or more.");
  if (!/^[a-z]{2}$/i.test(values.country)) throw new Error("--country must be a two-letter code, such as IN.");

  const { posted, workplace, type, level } = values;
  const filters = readFilters({ posted, workplace, type, level });
  for (const [name, value] of Object.entries({ posted, workplace, type, level })) {
    if (value && !Object.hasOwn(filters ?? {}, name)) throw new Error(`--${name} cannot be "${value}". Use --help for the choices.`);
  }

  // The profile has no company field, so a company is named as part of the role.
  const role = company ? `${values.role || "any job I can get"} at ${company}` : values.role || "the pasted job";
  const profile: Profile = {
    role,
    skills: values.skills.split(",").map((skill) => skill.trim()).filter(Boolean),
    years,
    country: values.country.toUpperCase(),
    place: values.place,
    education: values.education,
    filters,
  };
  const settings: Settings = {
    model: values.model as ModelId,
    geminiKey: process.env.GEMINI_API_KEY ?? "",
    openrouterKey: process.env.OPENROUTER_API_KEY ?? "",
    tavilyKey: process.env.TAVILY_API_KEY ?? "",
    serperKey: process.env.SERPER_API_KEY ?? "",
  };
  return {
    profile, settings, pasted: values.paste, question: values["what-if"],
    more: values.more, moreLog: values["more-log"] ?? values.log?.replace(/(\.md)?$/i, "-more.md"),
    log: values.log, whatIfLog: values["what-if-log"] ?? values.log?.replace(/(\.md)?$/i, "-what-if.md"), shorten: values.shorten,
  };
}

// ---------- Printing ----------
const cut = (text: string, most: number) => (text.length > most ? `${text.slice(0, most - 1)}…` : text);
const oneLine = (value: unknown, most: number) => cut(JSON.stringify(value).replace(/\s+/g, " "), most);

function describe(result: ToolResult): string {
  if (!result.ok) return `${result.error.code}: ${result.error.message} Hint: ${result.error.hint}`;
  return oneLine(result.data, 160) + (result.note ? ` (${result.note})` : "");
}

function printEvent(event: AgentEvent): void {
  if (event.type === "notice") console.log(`\n!  ${event.text}`);
  if (event.type === "step_start") {
    const { why: _why, ...input } = (event.input ?? {}) as Record<string, unknown>;
    console.log(`\n${event.n}  Why     ${event.why}\n   Tool    ${event.tool}\n   Input   ${oneLine(input, 200)}`);
  }
  if (event.type === "step_end") {
    // Tools can run side by side, so the result repeats its step number.
    console.log(`${event.step.n}  ${event.step.result.ok ? "Result " : "Failed "} ${describe(event.step.result)}\n   Time    ${(event.step.ms / 1000).toFixed(1)} s`);
  }
}

const TRUST: Record<Job["trust"], string> = {
  official: "Official board",
  confirmed: "Confirmed on company's board",
  unconfirmed: "Couldn't confirm with the company",
};

function printRun(run: Run): void {
  const jobs = new Map(run.jobs.map((job) => [job.id, job]));
  console.log("\n----------------------------------------");
  for (const verdict of ["open", "closed", "unsure"] as const) {
    for (const door of run.doors.filter((item) => item.verdict === verdict)) {
      const job = jobs.get(door.jobId);
      console.log(`\n${verdict.toUpperCase().padEnd(7)} ${[job?.title, job?.company, job?.location].filter(Boolean).join(", ")}`);
      if (door.quote) console.log(`        "${door.quote}"`);
      for (const blocker of door.blockers) console.log(`        Blocked by ${blocker.type} (${blocker.needs}): "${blocker.quote}"`);
      if (verdict === "unsure") console.log(`        ${door.why}`);
      if (job) console.log(`        ${TRUST[job.trust]}${job.url ? `, ${job.url}` : ""}`);
    }
  }
  const count = (verdict: string) => run.doors.filter((door) => door.verdict === verdict).length;
  console.log(`\n${count("open")} open, ${count("closed")} closed, ${count("unsure")} unsure, of ${run.doors.length} jobs checked`);
  if (run.summary) console.log(`\n${run.summary}`);
  if (run.problem) console.log(`\n${run.problem}`);
  console.log(`\nEnded: ${run.endedBy}. Model: ${run.model}. Model calls: ${run.modelCalls}. Tokens: ${run.usage.inputTokens} in, ${run.usage.outputTokens} out. Time: ${(run.ms / 1000).toFixed(1)} s.`);
}

async function saveLog(run: Run, path: string | undefined, shorten: boolean): Promise<void> {
  if (!path) return;
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, runToMarkdown(run, { shorten }));
  console.log(`Log saved to ${path}`);
}

async function main(): Promise<void> {
  const options = readOptions();
  if (!options) return console.log(HELP);
  const { profile, settings, question, shorten } = options;
  const pasted = await Promise.all(options.pasted.map((path) => readFile(path, "utf8")));

  const stop = new AbortController();
  // The first Ctrl+C stops the run and keeps its results. A second one closes the program at once.
  process.once("SIGINT", () => {
    console.log("\nStopping. Press Ctrl+C again to close at once.");
    stop.abort();
  });

  let search = await startRun({ profile, settings, pasted, signal: stop.signal, onEvent: printEvent });
  printRun(search);
  await saveLog(search, options.log, shorten);
  if (search.endedBy === "error") process.exitCode = 1;

  if (options.more && !stop.signal.aborted && search.endedBy !== "error") {
    if (canCheckMore(search)) {
      console.log("\n========================================\nCheck more jobs");
      search = await startRun({ profile, settings, signal: stop.signal, onEvent: printEvent, more: { previous: search } });
      printRun(search);
      await saveLog(search, options.moreLog, shorten);
      if (search.endedBy === "error") process.exitCode = 1;
    } else console.log("\nThere are no more found jobs to check.");
  }

  if (question && !stop.signal.aborted && search.endedBy !== "error") {
    console.log(`\n========================================\nWhat if: ${question}`);
    const whatIf = await startRun({ profile, settings, signal: stop.signal, onEvent: printEvent, whatIf: { question, previous: search } });
    printRun(whatIf);
    await saveLog(whatIf, options.whatIfLog, shorten);
    if (whatIf.endedBy === "error") process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error((error as Error).message);
  process.exitCode = 1;
});

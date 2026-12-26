import { APP_NAME } from "./config.ts";
import { redact, removeKeys } from "./redact.ts";
import type { Message, Run, ToolCall, ToolResult } from "./types.ts";

const CUT = "[shortened]";
/** In a shortened log, any longer text in a read_job result is treated as the posting. */
const LONG_TEXT = 300;

type ToolMessage = Extract<Message, { role: "tool" }>;

/** Turns a saved run into a complete, readable record. Written by code only, so it shows what really happened. */
export function runToMarkdown(savedRun: Run, { shorten = false }: { shorten?: boolean } = {}): string {
  // Cleaned before anything becomes JSON, because "\n98765..." in JSON would hide the start of a number.
  const run = clean(savedRun);
  const parts = [
    `# ${APP_NAME} run log`,
    [
      `- Date: ${run.startedAt}`,
      `- Kind: ${{ search: "search", whatif: "what if", more: "check more jobs" }[run.kind]}`,
      `- Model: ${run.model}`,
      `- Model calls: ${run.modelCalls}`,
      `- Tokens: ${run.usage.inputTokens} in, ${run.usage.outputTokens} out`,
      `- Time: ${seconds(run.ms)}`,
    ].join("\n"),
    "## Profile", json(run.profile),
    "## Goal", fenced(run.goal),
    "## System instructions", fenced(run.instructions),
    "## Tools", ...run.tools.flatMap((tool) => [`### ${oneLine(tool.name)}`, fenced(tool.description), json(tool.parameters)]),
    ...conversation(run, shorten),
    "## Final answer", run.summary ? fenced(run.summary) : "(none)",
    "## Doors", doorCounts(run),
    "## How the run ended", [run.endedBy, run.problem].filter(Boolean).join(": "),
  ];
  return `${parts.join("\n\n")}\n`;
}

/** Every message in its real order. The first one is the goal, which is already shown. */
function conversation(run: Run, shorten: boolean): string[] {
  const parts: string[] = [];
  let reply = 0;
  let stepIndex = 0;
  let calls: ToolCall[] = [];
  let callIndex = 0;

  run.messages.forEach((message, position) => {
    if (message.role === "user") {
      if (position > 0) parts.push(`## Note from ${APP_NAME} to the model`, fenced(message.text));
    } else if (message.role === "model") {
      reply++;
      calls = message.toolCalls;
      callIndex = 0;
      parts.push(
        `## LLM response ${reply}`,
        `Model: ${message.model}. Sent to it: the full history so far (${position} ${position === 1 ? "message" : "messages"}).`,
      );
      if (message.text) parts.push("Text:", fenced(message.text));
      message.toolCalls.forEach((call, i) => parts.push(...toolCall(call, label(reply, i, calls.length))));
      if (!message.text && calls.length === 0) parts.push("(empty reply)");
    } else {
      const call = calls[callIndex];
      // A call that never ran has a result but no step.
      const step = isNotRun(message.result) ? undefined : run.steps[stepIndex++];
      parts.push(
        `## Tool result ${label(reply, callIndex, calls.length)}`,
        [`Tool: ${oneLine(message.name)}`, step && `Time: ${seconds(step.ms)}`].filter(Boolean).join("\n"),
        json(shorten ? shortenPosting(message, call, run) : message.result),
      );
      callIndex++;
    }
  });
  return parts;
}

function toolCall(call: ToolCall, number: string): string[] {
  const { why, ...input } = call.input;
  return [`### Tool call ${number}`, `Why: ${oneLine(String(why ?? "(not given)"))}\nTool call: ${oneLine(call.name)}\nInput:`, json(input)];
}

const label = (reply: number, i: number, total: number): string => (total > 1 ? `${reply}.${i + 1}` : `${reply}`);
const isNotRun = (result: ToolResult): boolean => !result.ok && result.error.code === "not_run";

function doorCounts({ doors }: Run): string {
  const count = (verdict: string) => doors.filter((door) => door.verdict === verdict).length;
  return `${count("open")} open, ${count("closed")} closed, ${count("unsure")} unsure, ${doors.length} checked`;
}

// ---------- Shortening ----------

/** Keeps only the quoted lines of a posting and a link to it, because the text belongs to the employer. */
function shortenPosting(message: ToolMessage, call: ToolCall | undefined, run: Run): ToolResult {
  const { result } = message;
  const jobId = String(call?.input.job_id ?? "");
  const quotes = quotesFor(jobId, run);
  // check_door can answer with lines that the AI skipped, which are also text of the posting.
  if (message.name === "check_door" && !result.ok && result.error.message.length > LONG_TEXT) {
    return { ok: false, error: { ...result.error, message: keepQuotedLines(result.error.message, quotes) } };
  }
  if (message.name !== "read_job" || !result.ok) return result;
  const data = mapStrings(result.data, (text) => (text.length > LONG_TEXT ? keepQuotedLines(text, quotes) : text));
  const url = run.jobs.find((job) => job.id === jobId)?.url;
  return { ...result, data: url && isRecord(data) ? { ...data, job_url: url } : data };
}

function quotesFor(jobId: string, run: Run): string[] {
  const door = run.doors.find((item) => item.jobId === jobId);
  return door ? [door.quote, ...[...door.blockers, ...(door.met ?? [])].map((item) => item.quote)].filter((quote) => quote !== undefined) : [];
}

function keepQuotedLines(text: string, quotes: string[]): string {
  const pieces = text.split(/\n+|(?<=[.!?;•])\s+/).filter((piece) => piece.trim());
  // Quotes are found in the joined text, because one quote can cover several pieces.
  let joined = "";
  const ranges = pieces.map((piece) => {
    const start = joined.length;
    joined += `${plain(piece)} `;
    return { start, end: joined.length - 1 };
  });
  const found = quotes.map(plain).filter(Boolean)
    .map((quote) => ({ start: joined.indexOf(quote), length: quote.length }))
    .filter(({ start }) => start >= 0);
  const isQuoted = ranges.map((range) => found.some((quote) => quote.start < range.end && quote.start + quote.length > range.start));

  return pieces
    .map((piece, i) => (isQuoted[i] ? piece : CUT))
    .filter((piece, i, all) => piece !== CUT || all[i - 1] !== CUT)
    .join("\n");
}

/** Ignores the same small differences as the quote check: case, spacing, quotation marks and dashes. */
const plain = (text: string): string =>
  text.toLowerCase().replace(/[‘’‚‛′`]/g, "'").replace(/[“”„‟″]/g, '"').replace(/[‐-―−]/g, "-").replace(/\s+/g, " ").trim();

// ---------- Helpers ----------

/** Removes private details and leaves out the providers' raw replies, which hold thought signatures. */
function clean(run: Run): Run {
  const messages = run.messages.map((message): Message => {
    if (message.role !== "model") return message;
    const { raw: _raw, ...rest } = message;
    return rest;
  });
  return mapStrings({ ...run, messages }, (text) => removeKeys(redact(text))) as Run;
}

function mapStrings(value: unknown, change: (text: string) => string): unknown {
  if (typeof value === "string") return change(value);
  if (Array.isArray(value)) return value.map((item) => mapStrings(item, change));
  if (isRecord(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, mapStrings(item, change)]));
  return value;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A fence longer than any run of backticks inside, so a posting cannot close it early. */
function fenced(text: string, language = "text"): string {
  const longest = Math.max(0, ...Array.from(text.matchAll(/`+/g), (match) => match[0].length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}${language}\n${text}\n${fence}`;
}

const json = (value: unknown): string => fenced(JSON.stringify(value, null, 2) ?? "undefined", "json");
const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();
const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;

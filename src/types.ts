// The shared contract. Every part of the app depends on this file and on nothing else's internals.

// ---------- Jobs ----------
export type JobType = "full-time" | "part-time" | "contract" | "internship";
/** What the user wants to see. Applied by code, never by the AI. A missing one means "any". */
export interface Filters {
  posted?: "day" | "week" | "month";
  workplace?: "remote" | "office";
  type?: JobType;
  level?: "entry" | "mid" | "senior";
}

export interface Profile {
  skills: string[];
  years: number;
  role: string;
  /** Two-letter code, such as "IN". */
  country: string;
  /** Such as "Pune" or "remote". */
  place?: string;
  education?: string;
  /** Such as "English, Hindi". */
  languages?: string;
  filters?: Filters;
}

export type JobSource = "himalayas" | "greenhouse" | "lever" | "ashby" | "smartrecruiters" | "web" | "pasted";
export type Trust = "official" | "confirmed" | "unconfirmed";

/** A job as a source returns it, before our code gives it an ID. */
export interface SourceJob {
  title: string;
  company: string;
  location: string;
  /** Always from a job source, never from the AI. Empty for pasted jobs. */
  url: string;
  source: JobSource;
  /** ISO date. Himalayas only says when a job was last updated. */
  date?: { value: string; kind: "posted" | "updated" };
  /** Only when the source states it. */
  pay?: string;
  /** Only when the source states it. */
  type?: JobType;
  /** Short extract, shown to the AI in search results. */
  snippet?: string;
  /** Full original plain text, when the source already returned it. */
  text?: string;
  /** Whatever the source needs to fetch the full text later. */
  ref?: string;
}

export interface Job extends SourceJob {
  /** J1, J2, ... issued by our code. */
  id: string;
  trust: Trust;
}

export type Verdict = "open" | "closed" | "unsure";
export type BlockerType = "experience" | "skill" | "degree" | "location" | "language" | "other";
export interface Blocker { type: BlockerType; needs: string; quote: string }
/** `blockers` are must-haves the user does not meet, `met` the ones they do. */
export interface Door { jobId: string; verdict: Verdict; why: string; quote?: string; blockers: Blocker[]; met?: Blocker[] }

// ---------- Job sources (src/jobs/sources.ts) ----------
export interface Board {
  company: string;
  url: string;
  source: JobSource;
  jobs: SourceJob[];
  /** Found through a shortened name on a system that does not state the company, so it may be another one. */
  guessed?: true;
}

export interface JobSources {
  /** False when no Tavily or Serper key is set. search_web is then not offered to the AI. */
  readonly canSearchWeb: boolean;
  searchRemote(q: { query: string; country: string; level: string; type?: JobType; posted?: Filters["posted"] }, signal: AbortSignal): Promise<{ total: number; jobs: SourceJob[] }>;
  /** Tries every job board system. Null when the company has no public board on any of them. */
  findBoard(company: string, signal: AbortSignal): Promise<Board | null>;
  /** Without `posted`, pages from the last month are searched, because older jobs are often filled. */
  searchWeb(query: string, signal: AbortSignal, posted?: Filters["posted"]): Promise<{ provider: "tavily" | "serper"; jobs: SourceJob[] }>;
  /** Full plain text of a posting. */
  readText(job: SourceJob, signal: AbortSignal): Promise<string>;
  /** Whether a job is in the country or open to people there. */
  isInCountry(job: SourceJob, country: string): boolean;
}

/** Thrown by job sources. Tools turn it into a helpful error for the AI. */
export class SourceError extends Error {
  code: "not_found" | "rate_limited" | "quota_reached" | "bad_key" | "cannot_read_page" | "source_down";
  constructor(code: SourceError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

// ---------- Tools (src/tools/index.ts) ----------
export type ToolResult =
  | { ok: true; data: unknown; note?: string }
  | { ok: false; error: { code: string; message: string; hint: string } };

export interface ToolDefinition { name: string; description: string; parameters: Record<string, unknown> }

export interface Toolbox {
  definitions: ToolDefinition[];
  /** Validates, runs and never throws, except when `signal` is aborted. */
  run(name: string, input: unknown, signal: AbortSignal): Promise<ToolResult>;
  /** What the AI still has to do before it may finish. Undefined when nothing is left. */
  unfinished?(): string | undefined;
}

// ---------- Models (src/models/*) ----------
export interface ToolCall { id: string; name: string; input: Record<string, unknown> }
export interface Usage { inputTokens: number; outputTokens: number }

export type Message =
  | { role: "user"; text: string }
  /** `raw` is the provider's own reply, sent back exactly as received to the same model. */
  | { role: "model"; text: string; toolCalls: ToolCall[]; model: string; raw?: unknown }
  | { role: "tool"; callId: string; name: string; result: ToolResult };

export interface ModelReply { text: string; toolCalls: ToolCall[]; raw: unknown; usage: Usage }

export interface ModelAdapter {
  next(req: {
    model: string;
    apiKey: string;
    instructions: string;
    tools: ToolDefinition[];
    history: Message[];
    signal: AbortSignal;
  }): Promise<ModelReply>;
}

export class ModelError extends Error {
  kind: "busy" | "limit" | "key" | "offline" | "other";
  constructor(kind: ModelError["kind"], message: string) {
    super(message);
    this.kind = kind;
  }
}

/** A model that is ready to use. The first in a list is the main one, the rest are backups in order. */
export interface ModelChoice { id: string; name: string; adapter: ModelAdapter; apiKey: string }

// ---------- Runs ----------
export interface Step { n: number; why: string; tool: string; input: unknown; result: ToolResult; ms: number }
export type EndedBy = "finished" | "stopped" | "limit" | "error";

/** What the agent loop returns (src/agent/loop.ts). */
export interface Outcome {
  messages: Message[];
  steps: Step[];
  summary: string;
  endedBy: EndedBy;
  /** Plain message for the user when endedBy is "limit" or "error". */
  problem?: string;
  /** The last model used. */
  model: string;
  modelCalls: number;
  usage: Usage;
}

export interface Run extends Outcome {
  id: string;
  /** "more" continues an earlier run with the jobs it found but did not check. */
  kind: "search" | "whatif" | "more";
  startedAt: string;
  ms: number;
  profile: Profile;
  goal: string;
  instructions: string;
  tools: ToolDefinition[];
  jobs: Job[];
  doors: Door[];
}

export type AgentEvent =
  | { type: "thinking"; call: number; model: string }
  /** Such as "Gemini is busy. Trying the backup model." */
  | { type: "notice"; text: string }
  | { type: "step_start"; n: number; why: string; tool: string; input: unknown }
  | { type: "step_end"; step: Step }
  /** Sent after every step by startRun, with everything found so far. */
  | { type: "doors"; jobs: Job[]; doors: Door[] };

// ---------- Settings (src/storage.ts) ----------
export type ModelId = "gemini-3.5-flash-lite" | "gemini-3.1-flash-lite" | "z-ai/glm-5.3:free";
export interface Settings { model: ModelId; geminiKey: string; openrouterKey: string; tavilyKey: string; serperKey: string }

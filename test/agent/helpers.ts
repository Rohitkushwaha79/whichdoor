import type { AgentEvent, Message, ModelAdapter, ModelChoice, ModelReply, ToolCall, Toolbox, ToolResult } from "../../src/types.ts";
import { runAgent, type RunOptions } from "../../src/agent/loop.ts";

export type Request = Parameters<ModelAdapter["next"]>[0];
type Script = (ModelReply | Error | ((request: Request) => Promise<ModelReply>))[];

export const call = (id: string, name: string, input: Record<string, unknown> = {}): ToolCall =>
  ({ id, name, input: { why: `because ${id}`, ...input } });

export const reply = (text: string, ...toolCalls: ToolCall[]): ModelReply =>
  ({ text, toolCalls, raw: { signature: `raw ${text}` }, usage: { inputTokens: 10, outputTokens: 2 } });

/** A model that gives prepared answers and remembers a copy of every request. */
export function scripted(id: string, script: Script): ModelChoice & { requests: Request[] } {
  const requests: Request[] = [];
  const adapter: ModelAdapter = {
    async next(request) {
      requests.push({ ...request, history: structuredClone(request.history) });
      const next = script[requests.length - 1];
      if (next === undefined) throw new Error("The script has no more replies");
      if (next instanceof Error) throw next;
      return typeof next === "function" ? next(request) : next;
    },
  };
  return { id, name: id, adapter, apiKey: "test-key", requests };
}

export function toolbox(run: Toolbox["run"] = async (name) => ({ ok: true, data: `${name} result` })): Toolbox {
  return { definitions: [{ name: "look", description: "Looks", parameters: { type: "object" } }], run };
}

export async function start(models: ModelChoice[], options: Partial<RunOptions> = {}) {
  const events: AgentEvent[] = [];
  const outcome = await runAgent({
    instructions: "Be useful",
    goal: "The goal",
    toolbox: toolbox(),
    models,
    limits: { maxTurns: 14, runMs: 60_000 },
    signal: new AbortController().signal,
    ...options,
    onEvent(event) {
      events.push(event);
      options.onEvent?.(event);
    },
  });
  const notices = events.flatMap((event) => (event.type === "notice" ? [event.text] : []));
  return { outcome, events, notices };
}

/** The IDs of tool calls and of tool results. The two lists must always be equal. */
export function callsAndResults(messages: Message[]): { calls: string[]; results: string[] } {
  return {
    calls: messages.flatMap((message) => (message.role === "model" ? message.toolCalls.map((item) => item.id) : [])),
    results: messages.flatMap((message) => (message.role === "tool" ? [message.callId] : [])),
  };
}

export const errorCode = (result: ToolResult | undefined): string | undefined => (result && !result.ok ? result.error.code : undefined);

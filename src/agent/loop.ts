import { abortable, createModelCaller } from "../models/policy.ts";
import {
  ModelError,
  type AgentEvent, type EndedBy, type Message, type ModelChoice, type Outcome, type Step, type Toolbox, type ToolCall, type ToolResult, type Usage,
} from "../types.ts";

/** After this share of the time limit, the agent is asked to finish with what it has. */
const WRAP_UP_AT = 0.85;

const FINISH_SOON =
  "You have one more reply that can use tools. Record verdicts for the postings you have read and call count_doors now. Do not start new searches.";
const FINISH_NOW = "Tools are no longer available. Write the final summary now, using only the results above.";
const EMPTY_REPLY = "Your last reply was empty. Call the tools you need next, or write the final summary.";

export interface RunOptions {
  instructions: string;
  goal: string;
  toolbox: Toolbox;
  models: ModelChoice[];
  limits: { maxTurns: number; runMs: number };
  signal: AbortSignal;
  onEvent(event: AgentEvent): void;
}

/**
 * The agent: ask the model, run the tools it asks for, add the results to the history, and repeat.
 * The model remembers nothing between calls, so `messages` holds everything and is sent in full every time.
 */
export async function runAgent({ instructions, goal, toolbox, models, limits, signal, onEvent }: RunOptions): Promise<Outcome> {
  const messages: Message[] = [{ role: "user", text: goal }];
  const steps: Step[] = [];
  const usage: Usage = { inputTokens: 0, outputTokens: 0 };
  const model = createModelCaller(models, (text) => onEvent({ type: "notice", text }));
  const started = Date.now();
  const timeUp = AbortSignal.timeout(limits.runMs);
  const stopOrTimeUp = AbortSignal.any([signal, timeUp]);
  let modelCalls = 0;
  let previousReplyWasEmpty = false;
  let reminded = false;

  try {
    for (let turn = 1; turn <= limits.maxTurns; turn++) {
      const mustFinish = turn === limits.maxTurns || Date.now() - started > limits.runMs * WRAP_UP_AT;
      if (mustFinish) messages.push({ role: "user", text: FINISH_NOW });
      else if (turn === limits.maxTurns - 1) messages.push({ role: "user", text: FINISH_SOON });

      // 1. Ask the model, sending the complete history.
      stopOrTimeUp.throwIfAborted();
      onEvent({ type: "thinking", call: turn, model: model.current.name });
      modelCalls = turn;
      const reply = await model.ask({
        instructions,
        tools: mustFinish ? [] : toolbox.definitions,
        history: messages,
        signal: stopOrTimeUp,
      });
      usage.inputTokens += reply.usage.inputTokens;
      usage.outputTokens += reply.usage.outputTokens;

      // 2. Add its reply to the history.
      messages.push({ role: "model", text: reply.text, toolCalls: reply.toolCalls, model: model.current.id, raw: reply.raw });

      // 3. No tool calls means that the reply is the final answer.
      if (mustFinish) return end("limit", limitProblem(), reply.text);
      if (reply.toolCalls.length === 0) {
        // Small models sometimes finish too early. They are reminded once, if there is room to act on it.
        const left = !reminded && turn <= limits.maxTurns - 3 ? toolbox.unfinished?.() : undefined;
        if (reply.text && left) {
          reminded = true;
          messages.push({ role: "user", text: left });
          continue;
        }
        if (reply.text) return end("finished", undefined, reply.text);
        if (previousReplyWasEmpty) return end("error", "The AI gave an empty answer twice. Your results so far are saved.");
        previousReplyWasEmpty = true;
        messages.push({ role: "user", text: EMPTY_REPLY });
        continue;
      }
      previousReplyWasEmpty = false;

      // 4. Run each tool and add its result to the history.
      for (const call of reply.toolCalls) {
        const result = await runStep(call, reply.text);
        messages.push({ role: "tool", callId: call.id, name: call.name, result });
        stopOrTimeUp.throwIfAborted();
      }
    }
    return end("limit", limitProblem()); // only when maxTurns is 0
  } catch (error) {
    if (signal.aborted) return end("stopped");
    if (timeUp.aborted) return end("limit", limitProblem());
    if (error instanceof ModelError) return end("error", error.message);
    return end("error", `Something went wrong: ${error instanceof Error ? error.message : String(error)}. Your results so far are saved.`);
  }

  async function runStep(call: ToolCall, replyText: string): Promise<ToolResult> {
    const { why: reason, ...input } = call.input;
    const why = typeof reason === "string" && reason ? reason : replyText;
    const n = steps.length + 1;
    const stepStarted = Date.now();
    onEvent({ type: "step_start", n, why, tool: call.name, input });

    let result: ToolResult;
    try {
      result = await abortable(toolbox.run(call.name, call.input, stopOrTimeUp), stopOrTimeUp);
    } catch (error) {
      result = stopOrTimeUp.aborted
        ? failure("stopped", "The run ended before this step finished.", "Start a new run to try again.")
        : failure("tool_failed", `The tool failed: ${String(error)}`, "Try a different tool or input.");
    }

    const step: Step = { n, why, tool: call.name, input, result, ms: Date.now() - stepStarted };
    steps.push(step);
    onEvent({ type: "step_end", step });
    return result;
  }

  function end(endedBy: EndedBy, problem?: string, summary = ""): Outcome {
    answerRemainingCalls(messages);
    return { messages, steps, summary, endedBy, ...(problem && { problem }), model: model.current.id, modelCalls, usage };
  }

  function limitProblem(): string {
    const limit = modelCalls >= limits.maxTurns ? `${limits.maxTurns} AI calls` : "time";
    return `This run reached its limit of ${limit}, so some jobs may not be checked. Your results so far are saved.`;
  }
}

/** Gives a result to every tool call that did not run, because each call must have exactly one. */
function answerRemainingCalls(messages: Message[]): void {
  const answered = messages.filter((message) => message.role === "tool").length;
  const calls = messages.flatMap((message) => (message.role === "model" ? message.toolCalls : []));
  for (const call of calls.slice(answered)) {
    const result = failure("not_run", "The run ended before this tool was used.", "Start a new run to try again.");
    messages.push({ role: "tool", callId: call.id, name: call.name, result });
  }
}

const failure = (code: string, message: string, hint: string): ToolResult => ({ ok: false, error: { code, message, hint } });

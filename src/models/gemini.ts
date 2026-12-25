import type { Message, ModelAdapter, ToolCall } from "../types.ts";
import { postJson } from "./policy.ts";

const ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/interactions";
/** Google's stand-in for tool calls that another company's model made. Without a signature, Gemini refuses the history. */
const NO_SIGNATURE = "skip_thought_signature_validator";

interface TextPart { type: string; text?: string }
/** One item of a Gemini conversation. Gemini adds fields of its own, such as `signature`, which must be kept. */
interface GeminiStep {
  type: string;
  id?: string;
  name?: string;
  arguments?: Record<string, unknown>;
  content?: TextPart[];
  [field: string]: unknown;
}
interface GeminiReply { steps?: GeminiStep[]; usage?: Record<string, number | undefined> }

export const gemini: ModelAdapter = {
  async next({ model, apiKey, instructions, tools, history, signal }) {
    const body = {
      model,
      system_instruction: instructions,
      input: history.flatMap(toSteps),
      ...(tools.length > 0 && { tools: tools.map((tool) => ({ type: "function", ...tool })) }),
      store: false, // Google does not keep the run as a saved interaction
      generation_config: { thinking_level: "low" },
    };
    const headers = { "x-goog-api-key": apiKey, "api-revision": "2026-05-20" };
    const reply = (await postJson(ENDPOINT, headers, body, signal)) as GeminiReply;

    const steps = Array.isArray(reply.steps) ? reply.steps : [];
    const usage = reply.usage ?? {};
    return {
      text: steps.filter((step) => step.type === "model_output").map(textOf).join("\n").trim(),
      toolCalls: steps.filter((step) => step.type === "function_call").map(toToolCall),
      raw: steps,
      usage: {
        inputTokens: usage.total_input_tokens ?? 0,
        // Thinking is billed as output.
        outputTokens: (usage.total_output_tokens ?? 0) + (usage.total_thought_tokens ?? 0),
      },
    };
  },
};

function toSteps(message: Message): GeminiStep[] {
  if (message.role === "user") return textStep("user_input", message.text);
  if (message.role === "tool") {
    const text = JSON.stringify(message.result);
    return [{ type: "function_result", call_id: message.callId, name: message.name, result: [{ type: "text", text }] }];
  }
  if (!message.text && message.toolCalls.length === 0) return []; // an empty reply has nothing to send back
  // Gemini models accept each other's steps, including `thought` (checked with 3.5 and 3.1 Flash-Lite in both directions).
  if (message.model.startsWith("gemini") && Array.isArray(message.raw)) return (message.raw as GeminiStep[]).flatMap(withoutEmptyText);
  const calls = message.toolCalls.map((call) => ({
    type: "function_call", id: call.id, name: call.name, arguments: call.input, signature: NO_SIGNATURE,
  }));
  return [...textStep("model_output", message.text), ...calls];
}

const textStep = (type: string, text: string): GeminiStep[] => (text ? [{ type, content: [{ type: "text", text }] }] : []);

/** Gemini can produce an empty text part, but refuses to take one back. */
function withoutEmptyText(step: GeminiStep): GeminiStep[] {
  if (step.type !== "model_output" || !step.content) return [step];
  const content = step.content.filter((part) => part.type !== "text" || part.text);
  return content.length > 0 ? [{ ...step, content }] : [];
}

const textOf = (step: GeminiStep): string => (step.content ?? []).map((part) => part.text ?? "").join("");

const toToolCall = (step: GeminiStep): ToolCall => ({ id: step.id ?? "", name: step.name ?? "", input: step.arguments ?? {} });

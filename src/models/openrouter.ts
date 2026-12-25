import type { Message, ModelAdapter, ToolCall } from "../types.ts";
import { errorFromStatus, postJson } from "./policy.ts";

const ENDPOINT = "https://openrouter.ai/api/v1/chat/completions";

interface ChatToolCall { id?: string; type: "function"; function: { name?: string; arguments?: string } }
interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content?: string | null;
  tool_calls?: ChatToolCall[] | null;
  tool_call_id?: string;
  /** The model's thinking, which OpenRouter asks to be sent back unchanged. */
  reasoning_details?: unknown;
}
interface ChatError { code?: number | string; message?: string }
interface ChatReply {
  choices?: { message?: ChatMessage; error?: ChatError }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
  error?: ChatError;
}

export const openrouter: ModelAdapter = {
  async next({ model, apiKey, instructions, tools, history, signal }) {
    const body = {
      model,
      messages: [{ role: "system", content: instructions }, ...toChatMessages(history, model)],
      ...(tools.length > 0 && { tools: tools.map((tool) => ({ type: "function", function: tool })) }),
    };
    const reply = (await postJson(ENDPOINT, { authorization: `Bearer ${apiKey}` }, body, signal)) as ChatReply;

    // OpenRouter can report a failure inside a reply that has HTTP status 200.
    const error = reply.error ?? reply.choices?.[0]?.error;
    if (error) throw errorFromStatus(Number(error.code) || 502, error.message ?? "");

    const message = reply.choices?.[0]?.message;
    return {
      text: message?.content?.trim() ?? "",
      toolCalls: (message?.tool_calls ?? []).map(toToolCall),
      raw: message,
      usage: { inputTokens: reply.usage?.prompt_tokens ?? 0, outputTokens: reply.usage?.completion_tokens ?? 0 },
    };
  },
};

function toChatMessages(history: Message[], model: string): ChatMessage[] {
  const chat: ChatMessage[] = [];
  for (const message of history) {
    const previous = chat.at(-1);
    if (message.role === "tool") {
      chat.push({ role: "tool", tool_call_id: message.callId, content: JSON.stringify(message.result) });
    } else if (message.role === "model") {
      if (message.text || message.toolCalls.length > 0) chat.push(toAssistantMessage(message, model));
    } else if (previous?.role === "user") {
      previous.content += `\n\n${message.text}`; // some models refuse two user messages in a row
    } else {
      chat.push({ role: "user", content: message.text });
    }
  }
  return chat;
}

function toAssistantMessage(message: Extract<Message, { role: "model" }>, model: string): ChatMessage {
  const thinking = message.model === model ? (message.raw as ChatMessage | undefined)?.reasoning_details : undefined;
  return {
    role: "assistant",
    content: message.text || null,
    ...(message.toolCalls.length > 0 && { tool_calls: message.toolCalls.map(toChatToolCall) }),
    ...(thinking !== undefined && { reasoning_details: thinking }),
  };
}

const toChatToolCall = (call: ToolCall): ChatToolCall => ({
  id: call.id,
  type: "function",
  function: { name: call.name, arguments: JSON.stringify(call.input) },
});

const toToolCall = (call: ChatToolCall, position: number): ToolCall => ({
  id: call.id || `call_${position + 1}`,
  name: call.function?.name ?? "",
  input: parseArguments(call.function?.arguments),
});

/** Bad JSON becomes an input the tools reject with a clear message, so the model can correct itself. */
function parseArguments(json = ""): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(json);
    if (typeof value === "object" && value !== null && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch { /* handled below */ }
  return { invalid_json: json.slice(0, 200) };
}

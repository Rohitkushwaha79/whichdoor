import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import { gemini } from "../../src/models/gemini.ts";
import { modelChoices } from "../../src/models/index.ts";
import { openrouter } from "../../src/models/openrouter.ts";
import { ModelError, type Message, type ModelAdapter, type Settings } from "../../src/types.ts";

afterEach(() => mock.restoreAll());

const raw = [
  { type: "thought", signature: "secret-signature" },
  { type: "function_call", id: "a", name: "look", arguments: { why: "x" }, signature: "s2" },
  { type: "model_output", content: [{ type: "text", text: "" }] },
];
/** A conversation in which the given model wrote the replies. */
const from = (writer: string): Message[] => [
  { role: "user", text: "Goal" },
  { role: "model", text: "Hi", toolCalls: [{ id: "a", name: "look", input: { why: "x" } }], model: writer, raw },
  { role: "tool", callId: "a", name: "look", result: { ok: true, data: 1 } },
  { role: "model", text: "", toolCalls: [], model: writer, raw: [{ type: "thought" }] },
  { role: "user", text: "Nudge one" },
  { role: "user", text: "Nudge two" },
];
const tools = [{ name: "look", description: "Looks", parameters: { type: "object" } }];

/** Runs an adapter against a fake server and returns the reply and what was sent. */
async function send(adapter: ModelAdapter, answer: unknown, { status = 200, model = "m1", withTools = true, history = from("m1") } = {}) {
  let sent: { url: string; headers: Record<string, string>; body: any } | undefined;
  mock.method(globalThis, "fetch", async (url: string, init: { headers: Record<string, string>; body: string }) => {
    sent = { url, headers: init.headers, body: JSON.parse(init.body) };
    return new Response(typeof answer === "string" ? answer : JSON.stringify(answer), { status });
  });
  const request = { model, apiKey: "k", instructions: "Rules", tools: withTools ? tools : [], history, signal: new AbortController().signal };
  const reply = await adapter.next(request);
  return { reply, sent: sent! };
}

const rejects = (adapter: ModelAdapter, answer: unknown, status: number, kind: ModelError["kind"]) =>
  assert.rejects(send(adapter, answer, { status }), (error) => error instanceof ModelError && error.kind === kind);

test("gemini: sends its own steps back exactly, without empty text", async () => {
  // The next model is a different Gemini model, which accepts the steps too.
  const { sent } = await send(gemini, { steps: [] }, { model: "gemini-b", history: from("gemini-a") });
  assert.equal(sent.headers["x-goog-api-key"], "k");
  assert.equal(sent.body.store, false);
  assert.deepEqual(sent.body.input, [
    { type: "user_input", content: [{ type: "text", text: "Goal" }] },
    raw[0],
    raw[1],
    { type: "function_result", call_id: "a", name: "look", result: [{ type: "text", text: '{"ok":true,"data":1}' }] },
    { type: "user_input", content: [{ type: "text", text: "Nudge one" }] },
    { type: "user_input", content: [{ type: "text", text: "Nudge two" }] },
  ]);
});

test("gemini: rebuilds a reply from another provider's model", async () => {
  const { sent } = await send(gemini, { steps: [] }, { withTools: false, history: from("z-ai/glm") });
  assert.deepEqual(sent.body.input.slice(1, 3), [
    { type: "model_output", content: [{ type: "text", text: "Hi" }] },
    { type: "function_call", id: "a", name: "look", arguments: { why: "x" }, signature: "skip_thought_signature_validator" },
  ]);
  assert.ok(!("tools" in sent.body));
});

test("gemini: reads text, several calls and usage", async () => {
  const { reply } = await send(gemini, {
    steps: [
      { type: "thought", signature: "s" },
      { type: "function_call", id: "1", name: "look", arguments: { q: 1 } },
      { type: "function_call", id: "2", name: "look", arguments: { q: 2 } },
      { type: "model_output", content: [{ type: "text", text: "Hello" }] },
    ],
    usage: { total_input_tokens: 100, total_output_tokens: 20, total_thought_tokens: 5 },
  });
  assert.equal(reply.text, "Hello");
  assert.deepEqual(reply.toolCalls.map((item) => item.id), ["1", "2"]);
  assert.deepEqual(reply.usage, { inputTokens: 100, outputTokens: 25 });
});

test("gemini: sorts failures by what to do about them", async () => {
  const error = (message: string) => ({ error: { message } });
  await rejects(gemini, error("high demand"), 503, "busy");
  await rejects(gemini, error("Quota exceeded"), 429, "limit");
  await rejects(gemini, error("API key not valid. Please pass a valid API key."), 400, "key");
  await rejects(gemini, error("denied"), 403, "key");
  await rejects(gemini, error("Missing text"), 400, "other");
  await rejects(gemini, "<html>gateway</html>", 200, "busy");
});

test("a failed connection means offline", async () => {
  mock.method(globalThis, "fetch", async () => { throw new TypeError("fetch failed"); });
  const request = { model: "m", apiKey: "k", instructions: "", tools: [], history: from("m1"), signal: new AbortController().signal };
  await assert.rejects(gemini.next(request), (error) => error instanceof ModelError && error.kind === "offline");
});

test("openrouter: builds the chat format and joins user messages in a row", async () => {
  const { sent } = await send(openrouter, { choices: [{ message: { role: "assistant", content: "ok" } }] });
  assert.equal(sent.headers.authorization, "Bearer k");
  assert.deepEqual(sent.body.messages, [
    { role: "system", content: "Rules" },
    { role: "user", content: "Goal" },
    { role: "assistant", content: "Hi", tool_calls: [{ id: "a", type: "function", function: { name: "look", arguments: '{"why":"x"}' } }] },
    { role: "tool", tool_call_id: "a", content: '{"ok":true,"data":1}' },
    { role: "user", content: "Nudge one\n\nNudge two" },
  ]);
  assert.deepEqual(sent.body.tools, [{ type: "function", function: tools[0] }]);
});

test("openrouter: invalid arguments become an input that tools can reject", async () => {
  const badCall = { id: "x", type: "function", function: { name: "look", arguments: '{"why": "unfini' } };
  const { reply } = await send(openrouter, {
    choices: [{ message: { role: "assistant", content: null, tool_calls: [badCall] } }],
    usage: { prompt_tokens: 7, completion_tokens: 3 },
  });
  assert.deepEqual(reply.toolCalls, [{ id: "x", name: "look", input: { invalid_json: '{"why": "unfini' } }]);
  assert.deepEqual(reply.usage, { inputTokens: 7, outputTokens: 3 });
});

test("openrouter: finds errors hidden in a successful response", async () => {
  await rejects(openrouter, { error: { code: 429, message: "Rate limit exceeded" } }, 200, "limit");
  await rejects(openrouter, { choices: [{ error: { code: 502, message: "Provider failed" } }] }, 200, "busy");
  await rejects(openrouter, { error: { message: "No auth" } }, 401, "key");
});

test("modelChoices: chosen model first, then the others that have a key", () => {
  const settings: Settings = { model: "gemini-3.5-flash-lite", geminiKey: "g", openrouterKey: "", tavilyKey: "", serperKey: "" };
  const ids = (patch: Partial<Settings>) => modelChoices({ ...settings, ...patch }).map((choice) => choice.id);
  assert.deepEqual(ids({}), ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite"]);
  assert.deepEqual(ids({ openrouterKey: "o" }), ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "z-ai/glm-5.3:free"]);
  assert.deepEqual(ids({ model: "z-ai/glm-5.3:free", openrouterKey: "o" }), ["z-ai/glm-5.3:free", "gemini-3.5-flash-lite", "gemini-3.1-flash-lite"]);
  assert.deepEqual(ids({ model: "z-ai/glm-5.3:free", openrouterKey: "o", geminiKey: " " }), ["z-ai/glm-5.3:free"]);
  assert.throws(() => ids({ geminiKey: "" }), (error) => error instanceof ModelError && error.kind === "key");
});

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { ModelError, type ModelReply } from "../../src/types.ts";
import { call, callsAndResults, errorCode, reply, scripted, start, toolbox } from "./helpers.ts";

const never = () => new Promise<never>(() => {});

describe("agent loop", { concurrency: true }, () => {
  test("sends the complete history with every model call", async () => {
    const model = scripted("m", [reply("one", call("a", "look")), reply("two", call("b", "look")), reply("Done")]);
    const { outcome } = await start([model]);

    assert.deepEqual(model.requests.map((request) => request.history.map((message) => message.role)), [
      ["user"],
      ["user", "model", "tool"],
      ["user", "model", "tool", "model", "tool"],
    ]);
    // Each request starts with exactly what the request before it contained.
    model.requests.slice(1).forEach((request, i) => {
      const before = model.requests[i]!.history;
      assert.deepEqual(request.history.slice(0, before.length), before);
    });
    assert.deepEqual(model.requests[1]!.history[1], { role: "model", model: "m", ...without(reply("one", call("a", "look")), "usage") });
    assert.equal(outcome.summary, "Done");
    assert.equal(outcome.endedBy, "finished");
    assert.equal(outcome.problem, undefined);
    assert.equal(outcome.modelCalls, 3);
    assert.deepEqual(outcome.usage, { inputTokens: 30, outputTokens: 6 });
  });

  test("runs the tool calls of one reply in order, one result each", async () => {
    const ran: string[] = [];
    const tools = toolbox(async (name, input) => {
      ran.push(`${name} ${(input as { q: string }).q}`);
      return { ok: true, data: 1 };
    });
    const model = scripted("m", [reply("", call("a", "look", { q: "1" }), call("b", "read", { q: "2" })), reply("Done")]);
    const { outcome, events } = await start([model], { toolbox: tools });

    assert.deepEqual(ran, ["look 1", "read 2"]);
    assert.deepEqual(callsAndResults(outcome.messages), { calls: ["a", "b"], results: ["a", "b"] });
    assert.deepEqual(outcome.steps.map(({ n, why, input }) => ({ n, why, input })), [
      { n: 1, why: "because a", input: { q: "1" } },
      { n: 2, why: "because b", input: { q: "2" } },
    ]);
    assert.deepEqual(events.map((event) => event.type), ["thinking", "step_start", "step_end", "step_start", "step_end", "thinking"]);
  });

  test("uses the reply's text when a call gives no reason", async () => {
    const model = scripted("m", [reply("Looking around", { id: "a", name: "look", input: {} }), reply("Done")]);
    assert.equal((await start([model])).outcome.steps[0]?.why, "Looking around");
  });

  test("passes tool errors back to the model and continues", async () => {
    const error = { code: "no_results", message: "Nothing found", hint: "Try a shorter title" };
    const model = scripted("m", [reply("", call("a", "look")), reply("Done")]);
    const { outcome } = await start([model], { toolbox: toolbox(async () => ({ ok: false, error })) });

    assert.deepEqual(model.requests[1]!.history.at(-1), { role: "tool", callId: "a", name: "look", result: { ok: false, error } });
    assert.equal(outcome.endedBy, "finished");
  });

  test("survives a toolbox that throws", async () => {
    const model = scripted("m", [reply("", call("a", "look")), reply("Done")]);
    const { outcome } = await start([model], { toolbox: toolbox(async () => { throw new Error("bug"); }) });
    assert.equal(errorCode(outcome.steps[0]?.result), "tool_failed");
    assert.equal(outcome.endedBy, "finished");
  });

  test("warns one call before the limit, then asks for an answer without tools", async () => {
    const looking = (id: string) => reply("", call(id, "look"));
    const model = scripted("m", [looking("a"), looking("b"), looking("c"), reply("Summary")]);
    const { outcome } = await start([model], { limits: { maxTurns: 4, runMs: 60_000 } });

    assert.deepEqual(model.requests.map((request) => request.tools.length), [1, 1, 1, 0]);
    assert.match(lastText(model.requests[2]!.history), /one more reply/);
    assert.match(lastText(model.requests[3]!.history), /final summary now/);
    assert.equal(outcome.summary, "Summary");
    assert.equal(outcome.endedBy, "limit");
    assert.match(outcome.problem ?? "", /limit of 4 AI calls/);
  });

  test("gives unrun calls a result when the last reply still asks for tools", async () => {
    const model = scripted("m", [reply("", call("a", "look")), reply("", call("b", "look"))]);
    const { outcome } = await start([model], { limits: { maxTurns: 2, runMs: 60_000 } });
    assert.equal(outcome.endedBy, "limit");
    assert.deepEqual(callsAndResults(outcome.messages), { calls: ["a", "b"], results: ["a", "b"] });
    assert.equal(outcome.steps.length, 1);
  });

  test("asks for the summary when time is nearly up", async () => {
    const slow = toolbox(async () => {
      await new Promise((resolve) => setTimeout(resolve, 900));
      return { ok: true, data: 1 };
    });
    const model = scripted("m", [reply("", call("a", "look")), reply("Summary")]);
    const { outcome } = await start([model], { toolbox: slow, limits: { maxTurns: 14, runMs: 1_000 } });
    assert.equal(model.requests[1]!.tools.length, 0);
    assert.equal(outcome.summary, "Summary");
    assert.match(outcome.problem ?? "", /limit of time/);
  });

  test("ends with 'limit' when the time runs out during a model call", async () => {
    const keepAlive = setTimeout(() => {}, 2_000);
    const { outcome } = await start([scripted("m", [never])], { limits: { maxTurns: 14, runMs: 30 } });
    clearTimeout(keepAlive);
    assert.equal(outcome.endedBy, "limit");
  });

  test("retries one empty reply with a nudge", async () => {
    const model = scripted("m", [reply(""), reply("Done")]);
    const { outcome } = await start([model]);
    assert.match(lastText(model.requests[1]!.history), /was empty/);
    assert.equal(outcome.endedBy, "finished");
  });

  test("ends after two empty replies", async () => {
    const { outcome } = await start([scripted("m", [reply(""), reply("")])]);
    assert.equal(outcome.endedBy, "error");
    assert.match(outcome.problem ?? "", /empty answer twice/);
  });

  test("ends with a plain problem on an unexpected error", async () => {
    const { outcome } = await start([scripted("m", [reply("", call("a", "look")), new ModelError("offline", "fetch failed")])]);
    assert.equal(outcome.endedBy, "error");
    assert.equal(outcome.problem, "You're offline. Your results so far are saved.");
    assert.equal(outcome.steps.length, 1);
  });
});

describe("Stop", { concurrency: true }, () => {
  const promptly = async (run: (stop: AbortController) => ReturnType<typeof start>) => {
    const stop = new AbortController();
    const started = Date.now();
    const result = await run(stop);
    assert.ok(Date.now() - started < 1_000, "Stop must be quick");
    assert.equal(result.outcome.endedBy, "stopped");
    assert.equal(result.outcome.problem, undefined);
    const { calls, results } = callsAndResults(result.outcome.messages);
    assert.deepEqual(results, calls);
    return result;
  };
  const check = async (run: Parameters<typeof promptly>[0]): Promise<void> => { await promptly(run); };
  const soon = (stop: AbortController) => setTimeout(() => stop.abort(), 20);

  test("during a model call that ignores the signal", () => check((stop) => {
    const model = scripted("m", [reply("", call("a", "look")), () => { soon(stop); return never(); }]);
    return start([model], { signal: stop.signal });
  }));

  test("during a tool call, keeping finished steps", async () => {
    const { outcome } = await promptly((stop) => {
      const tools = toolbox(async (name) => {
        if (name === "look") return { ok: true, data: "kept" };
        soon(stop);
        return never();
      });
      const calls = [call("a", "look"), call("b", "read"), call("c", "read")];
      return start([scripted("m", [reply("", ...calls)])], { toolbox: tools, signal: stop.signal });
    });
    assert.deepEqual(outcome.steps.map((step) => errorCode(step.result)), [undefined, "stopped"]);
    const last = outcome.messages.at(-1);
    assert.equal(last?.role === "tool" ? errorCode(last.result) : "", "not_run");
  });

  test("during the wait before a retry", () => check((stop) => {
    soon(stop);
    return start([scripted("m", [new ModelError("busy", "503")])], { signal: stop.signal });
  }));

  test("before the first model call", async () => {
    const model = scripted("m", [reply("Done")]);
    await promptly((stop) => {
      stop.abort();
      return start([model], { signal: stop.signal });
    });
    assert.equal(model.requests.length, 0);
  });
});

const lastText = (history: { role: string; text?: string }[]): string => history.at(-1)?.text ?? "";
function without(value: ModelReply, key: "usage"): Partial<ModelReply> {
  const { [key]: _, ...rest } = value;
  return rest;
}

test("the agent is reminded once when it finishes with work left, but not near its limit", async () => {
  const box = { ...toolbox(), unfinished: () => "Judge J2." };
  const model = scripted("a", [reply("Done"), reply("", call("1", "look")), reply("Really done")]);
  const { outcome } = await start([model], { toolbox: box });
  assert.deepEqual([outcome.endedBy, outcome.summary, outcome.modelCalls], ["finished", "Really done", 3]);
  assert.deepEqual(model.requests[1]!.history.at(-1), { role: "user", text: "Judge J2." });

  const late = await start([scripted("a", [reply("Done")])], { toolbox: box, limits: { maxTurns: 3, runMs: 60_000 } });
  assert.deepEqual([late.outcome.endedBy, late.outcome.summary], ["finished", "Done"]);
});

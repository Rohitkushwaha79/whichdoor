import assert from "node:assert/strict";
import { beforeEach, mock, test } from "node:test";
import { retryAfterMs } from "../../src/models/policy.ts";
import { ModelError } from "../../src/types.ts";
import { call, reply, scripted, start } from "./helpers.ts";

const busy = () => new ModelError("busy", "The model is overloaded");
const limit = (message = "Quota exceeded") => new ModelError("limit", message);

// Waits are recorded and skipped, so these tests are instant.
let waits: number[] = [];
const realSetTimeout = globalThis.setTimeout;
beforeEach(() => {
  waits = [];
  mock.restoreAll();
  mock.method(globalThis, "setTimeout", (run: () => void, ms: number) => {
    waits.push(ms);
    return realSetTimeout(run, 0);
  });
});

test("busy: waits 3 seconds and tries the same model again", async () => {
  const main = scripted("gemini-a", [busy(), reply("Done")]);
  const { outcome, notices } = await start([main, scripted("gemini-b", [])]);
  assert.equal(outcome.model, "gemini-a");
  assert.deepEqual(waits, [3_000]);
  assert.deepEqual(notices, ["Gemini is busy. Trying again in 3 seconds."]);
});

test("busy twice: moves to the backup and stays there", async () => {
  const main = scripted("gemini-a", [busy(), busy()]);
  const backup = scripted("gemini-b", [reply("", call("a", "look")), reply("Done")]);
  const { outcome, notices } = await start([main, backup]);
  assert.equal(outcome.model, "gemini-b");
  assert.equal(main.requests.length, 2);
  assert.equal(notices.at(-1), "Gemini is busy. Trying the backup model.");
  assert.deepEqual(outcome.messages.flatMap((message) => (message.role === "model" ? [message.model] : [])), ["gemini-b", "gemini-b"]);
});

test("busy everywhere: gives up after 4 failures", async () => {
  const main = scripted("gemini-a", [busy(), busy()]);
  const backup = scripted("gemini-b", [busy(), busy()]);
  const { outcome } = await start([main, backup]);
  assert.equal(main.requests.length + backup.requests.length, 4);
  assert.equal(outcome.endedBy, "error");
  assert.match(outcome.problem ?? "", /^Gemini is still busy/);
});

test("failures are forgotten after a success", async () => {
  const look = (id: string) => reply("", call(id, "look"));
  const main = scripted("gemini-a", [busy(), look("a"), busy(), look("b"), busy(), reply("Done")]);
  const { outcome } = await start([main, scripted("gemini-b", [])]);
  assert.equal(outcome.endedBy, "finished");
  assert.equal(outcome.model, "gemini-a");
});

test("limit: moves on at once, and ends when every model is used up", async () => {
  const main = scripted("gemini-a", [limit()]);
  const backup = scripted("gemini-b", [limit("Please retry in 45s.")]);
  const { outcome, notices } = await start([main, backup]);
  assert.deepEqual(waits, []);
  assert.deepEqual(notices, ["Gemini's free limit was reached. Trying the backup model."]);
  assert.equal(outcome.problem, "You've reached Gemini's free limit. Your results so far are saved.");
});

test("limit with a short wait: waits once on the last model", async () => {
  const once = await start([scripted("gemini-a", [limit("Please retry in 12.5s."), reply("Done")])]);
  assert.deepEqual(waits, [12_500]);
  assert.deepEqual(once.notices, ["Gemini's free limit was reached. Trying again in 13 seconds."]);
  assert.equal(once.outcome.endedBy, "finished");

  const twice = await start([scripted("gemini-a", [limit("Please retry in 5s."), limit("Please retry in 5s.")])]);
  assert.equal(twice.outcome.endedBy, "error");
});

test("a wrong key or no internet stops at once, without the backup", async () => {
  const problems = { key: "Gemini didn't accept this key. Check it in Settings.", offline: "You're offline. Your results so far are saved." };
  for (const kind of ["key", "offline"] as const) {
    const backup = scripted("gemini-b", [reply("Done")]);
    const { outcome } = await start([scripted("gemini-a", [new ModelError(kind, "raw detail")]), backup]);
    assert.equal(outcome.problem, problems[kind]);
    assert.equal(backup.requests.length, 0);
  }
});

test("other errors try the backup, then show a cleaned message", async () => {
  const other = () => new ModelError("other", "Bad request from AIzaSyA1234567890abcdef");
  const { outcome } = await start([scripted("gemini-a", [other()]), scripted("z-ai/x", [other()])]);
  assert.equal(outcome.problem, "OpenRouter returned an error: Bad request from [key removed] Your results so far are saved.");
});

test("reads the wait time from limit messages", () => {
  assert.equal(retryAfterMs("Please retry in 12.5s."), 12_500);
  assert.equal(retryAfterMs("Please retry in 533.2ms."), 533.2);
  assert.equal(retryAfterMs("Please retry in 1m3s"), 63_000);
  assert.equal(retryAfterMs("Please retry in 20h5m1s"), 72_301_000);
  assert.equal(retryAfterMs("Quota exceeded"), undefined);
});

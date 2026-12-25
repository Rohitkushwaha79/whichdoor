import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { clearAll, loadProfile, loadRuns, loadSettings, saveProfile, saveRun, saveSettings } from "../../src/storage.ts";
import type { Job, Run } from "../../src/types.ts";

let data: Record<string, unknown> = {};
let limit = Infinity;
// Copies on the way in and out, and refuses oversized data, as Chrome does.
const local = {
  get: async (key: string) => (key in data ? { [key]: structuredClone(data[key]) } : {}),
  set: async (items: Record<string, unknown>) => {
    if (JSON.stringify({ ...data, ...items }).length > limit) throw new Error("QUOTA_BYTES quota exceeded");
    Object.assign(data, structuredClone(items));
  },
  clear: async () => { data = {}; },
};
(globalThis as { chrome?: unknown }).chrome = { storage: { local } };
beforeEach(() => { data = {}; limit = Infinity; });

const job = (id: string, size = 20): Job => ({ id, title: "Analyst", company: "Acme", location: "Pune", url: "https://example.com", source: "lever", trust: "official", text: "x".repeat(size) });
const run = (id: string, o: { hoursAgo?: number; jobs?: Job[] } = {}): Run => ({
  id, kind: "search", startedAt: new Date(Date.now() - (o.hoursAgo ?? 0) * 3_600_000).toISOString(), ms: 1000,
  profile: { skills: ["Excel"], years: 0, role: "Analyst", country: "IN" }, goal: "", instructions: "", tools: [], messages: [], steps: [], summary: "",
  endedBy: "finished", model: "m", modelCalls: 1, usage: { inputTokens: 0, outputTokens: 0 },
  jobs: o.jobs ?? [job("J1")], doors: [{ jobId: "J1", verdict: "open", why: "", quote: "x", blockers: [] }],
});
const texts = (r: Run) => r.jobs.map((j) => j.text?.length);

test("settings and profile return as saved, and a missing or damaged one is safe", async () => {
  assert.deepEqual(await loadSettings(), { model: "gemini-3.5-flash-lite", geminiKey: "", openrouterKey: "", tavilyKey: "", serperKey: "" });
  assert.equal(await loadProfile(), null);
  const settings = { ...(await loadSettings()), geminiKey: "k", model: "z-ai/glm-5.3:free" as const };
  const profile = { skills: ["SQL"], years: 0, role: "Analyst", country: "IN", place: "Pune", education: "BSc", languages: "English" };
  await saveSettings(settings);
  await saveProfile(profile);
  assert.deepEqual(await loadSettings(), settings);
  assert.deepEqual(await loadProfile(), profile);
  data = { "v1:settings": { model: "gone", geminiKey: 5, tavilyKey: "t" }, "v1:profile": "broken", "v1:runs": { not: "a list" } };
  assert.deepEqual(await loadSettings(), { model: "gemini-3.5-flash-lite", geminiKey: "", openrouterKey: "", tavilyKey: "t", serperKey: "" });
  assert.equal(await loadProfile(), null);
  assert.deepEqual(await loadRuns(), []);
});

test("the newest 20 runs are kept, and saving at the same time loses none", async () => {
  assert.deepEqual(await Promise.all(Array.from({ length: 23 }, (_, i) => saveRun(run(`r${i}`)))), Array(23).fill(true));
  const ids = (await loadRuns()).map((r) => r.id);
  assert.equal(ids.length, 20);
  assert.deepEqual([ids[0], ids.at(-1)], ["r22", "r3"]);
});

test("one damaged run does not hide the others", async () => {
  await saveRun(run("good"));
  (data["v1:runs"] as unknown[]).unshift(null, { id: "half" }, { ...run("bad"), jobs: [null] });
  assert.deepEqual((await loadRuns()).map((r) => r.id), ["good"]);
});

test("job texts are deleted after a day", async () => {
  await saveRun(run("old", { hoursAgo: 25 }));
  await saveRun(run("new"));
  assert.deepEqual((await loadRuns()).map(texts), [[20], [undefined]]);
  assert.ok(!("text" in (data["v1:runs"] as Run[])[1]!.jobs[0]!), "also removed from storage");
});

test("when storage is full, old job texts go first, then old runs, and the newest keeps its texts", async () => {
  await saveRun(run("a", { jobs: [job("J1", 5000)] }));
  await saveRun(run("b", { jobs: [job("J1", 5000)] }));
  limit = 8000;
  assert.equal(await saveRun(run("c", { jobs: [job("J1", 5000)] })), true);
  let saved = await loadRuns();
  assert.deepEqual(saved.map((r) => r.id), ["c", "b", "a"]);
  assert.deepEqual(saved.map(texts), [[5000], [undefined], [undefined]]);
  limit = 6200;
  assert.equal(await saveRun(run("d", { jobs: [job("J1", 5000)] })), true);
  saved = await loadRuns();
  assert.equal(saved[0]!.id, "d");
  assert.deepEqual(texts(saved[0]!), [5000]);
  assert.ok(saved.length < 4);
});

test("a run that is too large alone loses unchecked texts, and saving never throws", async () => {
  limit = 3000;
  assert.equal(await saveRun(run("big", { jobs: [job("J1", 1000), job("J2", 9000)] })), true);
  assert.deepEqual((await loadRuns()).map(texts), [[1000, undefined]]);
  limit = 10;
  assert.equal(await saveRun(run("huge")), false);
  assert.deepEqual((await loadRuns()).map((r) => r.id), ["big"], "earlier runs are still there");
});

test("clearing removes everything, including a save that was already on its way", async () => {
  await saveSettings(await loadSettings());
  const saving = saveRun(run("r"));
  await Promise.all([saving, clearAll()]);
  assert.deepEqual(data, {});
});

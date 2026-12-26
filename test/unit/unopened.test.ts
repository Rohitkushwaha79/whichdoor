import assert from "node:assert/strict";
import { test } from "node:test";
import { unopenedJobs } from "../../src/jobs/unopened.ts";
import { JobRegistry } from "../../src/jobs/registry.ts";
import { canCheckMore, usedOneSite } from "../../src/panel/format.ts";
import { createToolbox } from "../../src/tools/index.ts";
import type { Blocker, Door, Job, JobSources, Run, Step, ToolResult } from "../../src/types.ts";

const job = (id: string): Job => ({ id, title: "Analyst", company: "Kite", location: "India", url: `https://example.com/${id}`, source: "himalayas", trust: "unconfirmed", text: "We need an analyst who writes reports. ".repeat(10) });
const door = (jobId: string, blockers: Blocker[] = []): Door => ({ jobId, verdict: blockers.length ? "closed" : "open", why: "", blockers });
const read = (id: string, result: ToolResult): Step => ({ n: 1, why: "", tool: "read_job", input: { job_id: id }, result, ms: 1 });
const failed = (code: string): ToolResult => ({ ok: false, error: { code, message: "", hint: "" } });
const profile = { skills: ["Excel"], years: 1, role: "Analyst", country: "IN" };
const run = (part: Partial<Run>) => ({ kind: "search" as const, profile, jobs: [job("J1"), job("J2")], doors: [door("J1")], steps: [], ...part });

test("jobs without a verdict are left, except pages that cannot be read", () => {
  const steps = [read("J2", { ok: true, data: {} }), read("J3", failed("cannot_read_page")), read("J4", failed("timeout"))];
  assert.deepEqual(unopenedJobs({ jobs: ["J1", "J2", "J3", "J4"].map(job), doors: [door("J1")], steps }).map(({ id }) => id), ["J2", "J4"]);
});

test("more jobs can be checked only when some are left", () => {
  assert.equal(canCheckMore(run({})), true);
  assert.equal(canCheckMore(run({ jobs: [job("J1")] })), false);
  assert.equal(canCheckMore(run({ doors: [] })), false);
});

test("a what if keeps the button, but doors judged before a new skill was added do not", () => {
  const doors = [door("J1", [{ type: "skill", needs: "SQL", quote: "" }])];
  assert.equal(canCheckMore(run({ kind: "whatif", doors })), true);
  assert.equal(canCheckMore(run({ kind: "whatif", doors, profile: { ...profile, skills: ["Excel", "SQL"] } })), false);
});

test("going on keeps the earlier verdicts, gives a full new reading limit, and counts everything", async () => {
  const sources = { canSearchWeb: false } as JobSources;
  const registry = JobRegistry.restore(Array.from({ length: 14 }, (_, i) => job(`J${i + 1}`)), [door("J1")]);
  const toolbox = createToolbox({ sources, registry, profile });
  const { signal } = new AbortController();
  for (let i = 2; i <= 13; i++) assert.equal((await toolbox.run("read_job", { why: "x", job_id: `J${i}` }, signal)).ok, true, `J${i}`);
  const again = await toolbox.run("read_job", { why: "x", job_id: "J1" }, signal);
  assert.ok(again.ok && /already opened/.test(again.note ?? ""), "an earlier job costs nothing");
  const past = await toolbox.run("read_job", { why: "x", job_id: "J14" }, signal);
  assert.ok(!past.ok && past.error.code === "read_limit");
  assert.equal(registry.doors().length, 1);
});

test("a run that goes on is not sent back to old web results", async () => {
  const web: Job = { ...job("J2"), source: "web" };
  const registry = JobRegistry.restore([job("J1"), web, job("J3")], [door("J1")]);
  const toolbox = createToolbox({ sources: { canSearchWeb: true } as JobSources, registry, profile: { ...profile, place: "Pune" } });
  assert.equal((await toolbox.run("read_job", { why: "x", job_id: "J3" }, new AbortController().signal)).ok, true);
});

test("the one-website note appears only when web search was off and every job came from Himalayas", () => {
  const web = { name: "search_web", description: "", parameters: {} };
  assert.equal(usedOneSite(run({ tools: [] }) as Run), true);
  assert.equal(usedOneSite(run({ tools: [web] }) as Run), false);
  assert.equal(usedOneSite(run({ tools: [], jobs: [job("J1"), { ...job("J2"), source: "lever" }] }) as Run), false);
});

test("the toolbox names jobs that were read but not judged", async () => {
  const registry = JobRegistry.restore([job("J1"), job("J2")], []);
  const toolbox = createToolbox({ sources: { canSearchWeb: false } as JobSources, registry, profile });
  assert.equal(toolbox.unfinished?.(), undefined);
  await toolbox.run("read_job", { why: "x", job_id: "J2." }, new AbortController().signal);
  assert.match(toolbox.unfinished?.() ?? "", /^You read J2 but/);
  registry.setDoor(door("J2"));
  assert.equal(toolbox.unfinished?.(), undefined);
});

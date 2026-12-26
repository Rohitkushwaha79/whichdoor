import assert from "node:assert/strict";
import { test } from "node:test";
import { buildGoal, buildInstructions } from "../../src/agent/prompt.ts";
import { filterMismatch, filterTexts, jobTypeOf, readFilters, withFilterWords } from "../../src/jobs/filters.ts";
import { JobRegistry } from "../../src/jobs/registry.ts";
import { createSources } from "../../src/jobs/sources.ts";
import { unopenedJobs } from "../../src/jobs/unopened.ts";
import { createToolbox } from "../../src/tools/index.ts";
import type { Filters, JobSources, Profile, SourceJob } from "../../src/types.ts";

const DAY = 86_400_000;
const signal = new AbortController().signal;
const profile: Profile = { skills: ["Excel"], years: 0, role: "Analyst", country: "IN" };
const job = (part: Partial<SourceJob> = {}): SourceJob => ({ title: "Data Analyst", company: "Kite", location: "", url: "https://kite.example/1", source: "web", ...part });
const daysOld = (days: number) => ({ value: new Date(Date.now() - days * DAY).toISOString(), kind: "posted" as const });
const fits = (part: Partial<SourceJob>, filters: Filters) => filterMismatch(job(part), filters) === undefined;

test("date: only a job that is known to be older is left out", () => {
  assert.deepEqual([0.5, 2, 8, 40].map((days) => fits({ date: daysOld(days) }, { posted: "day" })), [true, false, false, false]);
  assert.deepEqual([0.5, 2, 8, 40].map((days) => fits({ date: daysOld(days) }, { posted: "week" })), [true, true, false, false]);
  assert.deepEqual([8, 40].map((days) => fits({ date: daysOld(days) }, { posted: "month" })), [true, false]);
  assert.equal(fits({}, { posted: "day" }), true, "web search has already applied the date");
});

test("workplace: remote must be stated once the text is known, and office leaves out remote-only jobs", () => {
  assert.equal(fits({}, { workplace: "remote" }), true, "not known yet");
  assert.equal(fits({ text: "Join our Pune office." }, { workplace: "remote" }), false);
  assert.equal(fits({ text: "You can work from home." }, { workplace: "remote" }), true);
  assert.equal(fits({ source: "himalayas" }, { workplace: "remote" }), true);
  assert.equal(fits({ source: "himalayas" }, { workplace: "office" }), false);
  assert.equal(fits({ location: "Remote, India" }, { workplace: "office" }), false);
  assert.equal(fits({ location: "Pune, Remote", text: "This is a hybrid role." }, { workplace: "office" }), true);
});

test("job type: what the source states wins, then the title, then the text", () => {
  assert.deepEqual(["Full Time", "FullTime", "Permanent", "Part Time", "Contractor", "Intern", "Other", undefined].map(jobTypeOf),
    ["full-time", "full-time", "full-time", "part-time", "contract", "internship", undefined, undefined]);
  assert.equal(fits({ type: "full-time", text: "Work with our interns" }, { type: "internship" }), false);
  assert.equal(fits({ title: "Data Analyst Intern" }, { type: "full-time" }), false);
  assert.equal(fits({ title: "Data Analyst Intern" }, { type: "internship" }), true);
  assert.equal(fits({ text: "International company, internal tools." }, { type: "internship" }), false);
  assert.equal(fits({ text: "A six-month internship." }, { type: "internship" }), true);
});

test("level: clear titles decide", () => {
  assert.equal(fits({ title: "Senior Data Analyst" }, { level: "entry" }), false);
  assert.equal(fits({ title: "Lead Generation Executive" }, { level: "entry" }), true);
  assert.equal(fits({ title: "Junior Analyst" }, { level: "mid" }), false);
  assert.equal(fits({ title: "Graduate Trainee" }, { level: "senior" }), false);
});

test("pasted jobs are always checked, and saved filters are read with care", () => {
  assert.equal(filterMismatch(job({ source: "pasted", title: "Senior Intern" }), { level: "entry", type: "contract" }), undefined);
  assert.deepEqual(readFilters({ posted: "week", level: "boss", type: "toString", extra: 1 }), { posted: "week" });
  assert.equal(readFilters({ posted: "" }), undefined);
  assert.equal(readFilters("week"), undefined);
  assert.deepEqual(filterTexts({ level: "entry", posted: "day" }), ["Past 24 hours", "Entry level"]);
});

test("web searches get the filters as words, without repeats", () => {
  assert.equal(withFilterWords("data analyst Pune", { workplace: "remote", type: "part-time", level: "entry" }), "data analyst Pune remote part time fresher");
  assert.equal(withFilterWords("remote analyst internship", { workplace: "remote", type: "internship", level: "entry" }), "remote analyst internship");
});

test("Himalayas: newest first, and older pages are not read", async () => {
  const urls: URL[] = [];
  const pages = [[0.2, 1, 2], [3, 6, 9], [10]];
  const fetch = (async (link: string) => {
    const url = new URL(link);
    urls.push(url);
    const jobs = pages[Number(url.searchParams.get("page") ?? 1) - 1]!.map((days) => ({ title: `Analyst ${days}`, companyName: "Kite", employmentType: "Intern", minSalary: null, maxSalary: null, currency: null, pubDate: (Date.now() - days * DAY) / 1000, applicationLink: `https://himalayas.app/${days}` }));
    return new Response(JSON.stringify({ totalCount: 400, jobs }), { headers: { "content-type": "application/json" } });
  }) as unknown as typeof globalThis.fetch;
  const { total, jobs } = await createSources({ fetch }).searchRemote({ query: "analyst", country: "IN", level: "any", type: "internship", posted: "week" }, signal);
  assert.deepEqual([total, jobs.length, jobs[0]!.type], [5, 5, "internship"]);
  assert.equal(urls.length, 2);
  assert.deepEqual(["sort", "employment_type"].map((name) => urls[0]!.searchParams.get(name)), ["recent", "Intern"]);
});

const sources = (part: Partial<JobSources>) => ({ canSearchWeb: true, isInCountry: () => true, ...part }) as JobSources;

test("the user's level replaces the AI's, and office jobs are not searched on a remote-only site", async () => {
  let asked: unknown;
  const start = (filters: Filters) => createToolbox({ registry: new JobRegistry(), profile: { ...profile, filters }, sources: sources({ searchRemote: async (query) => { asked = query; return { total: 1, jobs: [job({ source: "himalayas" })] }; } }) });
  await start({ level: "senior", posted: "day" }).run("search_jobs", { why: "x", query: "analyst", country: "IN", level: "Entry-level" }, signal);
  assert.deepEqual(asked, { query: "analyst", country: "IN", level: "Senior", posted: "day" });
  assert.equal(start({ workplace: "office" }).definitions.some(({ name }) => name === "search_jobs"), false);
  assert.doesNotMatch(buildInstructions({ canSearchWeb: true, canSearchRemote: false }), /search_jobs covers/);
});

test("a posting whose full text breaks a filter is left out, costs no reading, and is not offered again", async () => {
  const registry = new JobRegistry();
  const { id } = registry.add(job({ text: "This is a full-time role in our Pune office. ".repeat(8) }), "unconfirmed");
  const toolbox = createToolbox({ registry, profile: { ...profile, filters: { type: "internship" } }, sources: sources({}) });
  const result = await toolbox.run("read_job", { why: "x", job_id: id }, signal);
  assert.ok(!result.ok && result.error.code === "filtered_out" && /Internship/.test(result.error.message));
  assert.equal(toolbox.unfinished?.(), undefined);
  assert.deepEqual(unopenedJobs({ jobs: registry.jobs(), doors: [], steps: [{ n: 1, why: "", tool: "read_job", input: { job_id: id }, result, ms: 1 }] }), []);
});

test("a company board says how many jobs the filters left out", async () => {
  const board = { company: "Kite", url: "https://kite.example", source: "lever" as const, jobs: [job({ source: "lever", date: daysOld(90) })] };
  const toolbox = createToolbox({ registry: new JobRegistry(), profile: { ...profile, filters: { posted: "week" } }, sources: sources({ findBoard: async () => board }) });
  const result = await toolbox.run("find_company_jobs", { why: "x", company: "Kite" }, signal);
  assert.ok(result.ok && /1 open jobs .* do not match the user's filters: Past week/.test(result.note ?? ""), JSON.stringify(result));
});

test("the goal names the filters only when there are some", () => {
  assert.match(buildGoal({ profile: { ...profile, filters: { posted: "week", workplace: "remote" } }, pastedIds: [] }), /Filters: Past week, Remote\./);
  assert.doesNotMatch(buildGoal({ profile, pastedIds: [] }), /Filters/);
});

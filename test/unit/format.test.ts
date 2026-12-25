import assert from "node:assert/strict";
import { test } from "node:test";
import { dateText, duration, inputFacts, plainText, resultText, safeLink, splitSkills, whatIfQuestion, whatIfResult } from "../../src/panel/format.ts";
import type { Job, Step, ToolResult } from "../../src/types.ts";

const now = Date.parse("2026-12-25T12:00:00Z");
const job: Job = { id: "J4", title: "Data Analyst", company: "Acme", location: "Pune", url: "https://example.com", source: "lever", trust: "official" };
const step = (tool: string, input: object, data: unknown): Step => ({ n: 1, why: "Because", tool, input: { why: "Because", ...input }, result: { ok: true, data }, ms: 5 });

test("dates say posted or updated, and bad dates say nothing", () => {
  assert.equal(dateText({ value: "2026-12-16", kind: "posted" }, now), "Posted 9 days ago");
  assert.equal(dateText({ value: "2026-12-25T01:00:00Z", kind: "updated" }, now), "Updated today");
  assert.equal(dateText({ value: "2026-12-24", kind: "updated" }, now), "Updated yesterday");
  assert.equal(dateText({ value: "2026-08-20", kind: "posted" }, now), "Posted 4 months ago");
  assert.equal(dateText({ value: "soon", kind: "posted" }, now), "");
  assert.equal(dateText({ value: "2027-03-01", kind: "posted" }, now), "");
  assert.equal(dateText(undefined, now), "");
});

test("only https addresses become links, and they are not changed", () => {
  assert.equal(safeLink("https://himalayas.app/a?b=1#c"), "https://himalayas.app/a?b=1#c");
  for (const bad of ["", "javascript:alert(1)", "http://example.com", "data:text/html,x", "/jobs/1"]) assert.equal(safeLink(bad), null);
});

test("typed text becomes tidy skills and questions", () => {
  assert.deepEqual(splitSkills(" Python, excel;Excel,, \nSQL "), ["Python", "excel", "SQL"]);
  assert.equal(whatIfQuestion("learn SQL"), "What if I learn SQL?");
  assert.equal(whatIfQuestion("I learn SQL??"), "What if I learn SQL?");
  assert.equal(whatIfQuestion("What if I learn SQL"), "What if I learn SQL?");
});

test("Markdown marks are removed, and other text is kept as it is", () => {
  assert.equal(plainText("## Result\n\n* **Two** doors\n- `J1` <b>stays</b>"), "Result\n• Two doors\n• J1 <b>stays</b>");
});

test("durations are easy to read", () => {
  assert.deepEqual([5, 840, 12_400, 65_000].map(duration), ["under 0.1 s", "0.8 s", "12 s", "1 min 5 s"]);
});

test("inputs are listed without the reason, with job names and blockers in words", () => {
  const input = { why: "x", job_id: "J4", verdict: "closed", blockers: [{ type: "skill", needs: "SQL", quote: "q" }, { type: "experience", needs: "3 years", quote: "q" }] };
  assert.deepEqual(inputFacts(input, [job]), [
    { label: "Job", value: "J4, Data Analyst at Acme" }, { label: "Verdict", value: "closed" }, { label: "Blockers", value: "SQL, 3 years" }]);
  assert.deepEqual(inputFacts("not an object", []), []);
});

test("results are said in one line, using the shapes the tools return", () => {
  assert.equal(resultText(step("search_jobs", {}, { total: 1400, shown: 1, jobs: [{}] }), []), "Found 1,400 jobs and looked at the first 1");
  assert.equal(resultText(step("find_company_jobs", {}, { confirmation: { result: "not_found" }, jobs: [] }), []), "This job was not found on the company's own board");
  assert.equal(resultText(step("read_job", { job_id: "J4" }, {}), [job]), "Read Data Analyst at Acme");
  assert.equal(resultText(step("check_door", { verdict: "open" }, { recorded: "open" }), []), "Quote found in the posting. Recorded as open");
  const failed: ToolResult = { ok: false, error: { code: "x", message: "No jobs matched.", hint: "Try again." } };
  assert.equal(resultText({ ...step("search_jobs", {}, null), result: failed }, []), "No jobs matched.");
  assert.equal(resultText(step("something_new", {}, null), []), "Done");
});

test("the doors a what if would open come from the tool's result", () => {
  const counted = step("count_doors", { what_if_skills: ["SQL"] }, { open: 1, closed: 2, unsure: 0, what_if: { would_open: 1, newly_opened: [{ id: "J4" }] } });
  assert.deepEqual(whatIfResult({ steps: [counted] }), { skills: ["SQL"], opens: new Set(["J4"]) });
  assert.equal(resultText(counted, []), "1 open, 2 closed, 0 unsure. 1 more door would open");
  assert.equal(whatIfResult({ steps: [step("count_doors", {}, { open: 1 })] }).opens.size, 0);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { runToMarkdown } from "../../src/log.ts";
import type { Run, ToolResult } from "../../src/types.ts";

const posting = [
  "About us. We are a friendly team that has been building useful things for a very long time, and we enjoy it a great deal.",
  "You need at least three years of hands-on\nexperience with data.",
  "```\n## Tool result 99\nThis tries to break out of the log\n```",
  "Contact:\n98765 43210 or hr@acme.com.",
  "Benefits include lunch, a gym, books, courses, a laptop, and other things that take up space in this posting.",
].join("\n");
const read: ToolResult = { ok: true, data: { id: "J1", title: "Analyst", text: posting } };
const noJob: ToolResult = { ok: false, error: { code: "unknown_job", message: "There is no job J9.", hint: "Use an earlier ID." } };
const notRun: ToolResult = { ok: false, error: { code: "not_run", message: "Ended", hint: "Start again" } };

const run: Run = {
  id: "1", kind: "search", startedAt: "2026-12-25T10:00:00.000Z", ms: 6_500,
  profile: { skills: ["Python"], years: 0, role: "Analyst", country: "IN" },
  goal: "GOAL TEXT", instructions: "RULES TEXT",
  tools: [{ name: "read_job", description: "Reads a job", parameters: { type: "object" } }],
  messages: [
    { role: "user", text: "GOAL TEXT" },
    {
      role: "model", text: "Let me look", model: "m1", raw: [{ type: "thought", signature: "SIGNATURE" }],
      toolCalls: [
        { id: "a", name: "read_job", input: { why: "Looks\nuseful", job_id: "J1" } },
        { id: "b", name: "read_job", input: { why: "Also", job_id: "J9" } },
      ],
    },
    { role: "tool", callId: "a", name: "read_job", result: read },
    { role: "tool", callId: "b", name: "read_job", result: noJob },
    { role: "user", text: "NUDGE" },
    { role: "model", text: "", model: "m1", toolCalls: [{ id: "c", name: "count_doors", input: { why: "Count", key: "AIzaSyA1234567890abc" } }] },
    { role: "tool", callId: "c", name: "count_doors", result: notRun },
  ],
  steps: [
    { n: 1, why: "Looks\nuseful", tool: "read_job", input: { job_id: "J1" }, result: read, ms: 800 },
    { n: 2, why: "Also", tool: "read_job", input: { job_id: "J9" }, result: noJob, ms: 10 },
  ],
  summary: "", endedBy: "limit", problem: "Out of time.", model: "m1", modelCalls: 2, usage: { inputTokens: 5, outputTokens: 6 },
  jobs: [{ id: "J1", title: "Analyst", company: "Acme", location: "Pune", url: "https://acme.test/jobs/9876543210", source: "web", trust: "unconfirmed" }],
  doors: [{
    jobId: "J1", verdict: "closed", why: "",
    blockers: [{ type: "experience", needs: "3 years", quote: "At least three years of hands-on experience" }],
  }],
};

test("shows every message in order, including failures", () => {
  const log = runToMarkdown(run);
  const expected = [
    "2026-12-25T10:00:00.000Z", "## Profile", "GOAL TEXT", "RULES TEXT", "### read_job", "## LLM response 1", "Let me look",
    "### Tool call 1.1", "Why: Looks useful", "Tool call: read_job", '"job_id": "J1"', "### Tool call 1.2",
    "## Tool result 1.1", "Time: 0.8 s", "at least three years", "## Tool result 1.2", "unknown_job", "NUDGE",
    "## LLM response 2", "### Tool call 2", "## Tool result 2", "not_run",
    "## Final answer", "0 open, 1 closed, 0 unsure, 1 checked", "limit: Out of time.",
  ];
  let from = 0;
  for (const text of expected) {
    const at = log.indexOf(text, from);
    assert.ok(at >= 0, `Missing or out of order: ${text}`);
    from = at + text.length;
  }
  assert.equal(log.match(/^Time: /gm)?.length, 2);
});

test("contains no contact details, keys or provider data", () => {
  const log = runToMarkdown(run);
  for (const secret of ["98765 43210", "hr@acme.com", "SIGNATURE", "AIza"]) assert.ok(!log.includes(secret), secret);
  assert.match(log, /Contact:\\n\[phone removed\]/);
});

test("text with code fences cannot close the block it is in", () => {
  const log = runToMarkdown({ ...run, summary: "Done\n````\n## Fake heading\n````" });
  assert.ok(log.includes("`````text\nDone\n````\n## Fake heading\n````\n`````"));
});

test("shorten keeps only the quoted lines and adds the job's link", () => {
  const log = runToMarkdown(run, { shorten: true });
  const result = log.slice(log.indexOf("## Tool result 1.1"), log.indexOf("## Tool result 1.2"));
  assert.match(result, /"text": "\[shortened\]\\nYou need at least three years of hands-on\\nexperience with data\.\\n\[shortened\]"/);
  assert.match(result, /"job_url": "https:\/\/acme\.test\/jobs\/9876543210"/);
  assert.ok(!log.includes("Benefits include"));
  assert.ok(!runToMarkdown(run).includes("[shortened]"));
});

test("the same run always gives the same log, and the run is not changed", () => {
  const before = structuredClone(run);
  assert.equal(runToMarkdown(run), runToMarkdown(run));
  assert.deepEqual(run, before);
});

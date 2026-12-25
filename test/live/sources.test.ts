// A small check of the real services. Run it before a release: it finds changes that fake data cannot.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createSources } from "../../src/jobs/sources.ts";
import type { JobSource } from "../../src/types.ts";

const sources = createSources({});
const signal = AbortSignal.timeout(45_000);
const REQUIREMENT = /\b(?:years?|experience|skills?|degree|knowledge|ability|proficien\w+)\b/i;

function checkText(text: string) {
  assert.ok(text.length > 300, `only ${text.length} characters`);
  assert.match(text, REQUIREMENT);
  assert.doesNotMatch(text, /<\/?(?:p|li|div|strong|ul|br)\b|&(?:amp|nbsp|lt|#\d+);/i, "HTML was left in the text");
}

test("himalayas", async () => {
  const { total, jobs } = await sources.searchRemote({ query: "data analyst", country: "IN", level: "Entry-level" }, signal);
  assert.ok(total > 0 && jobs.length > 0);
  for (const job of jobs) {
    assert.ok(job.title && job.company && job.url.startsWith("https://"));
    assert.equal(sources.isInCountry(job, "IN"), true, job.location);
  }
  checkText(await sources.readText(jobs[0]!, signal));
});

const BOARDS: [string, JobSource][] = [["Groww", "greenhouse"], ["Meesho", "lever"], ["Sarvam AI", "ashby"], ["Swiggy", "smartrecruiters"]];
for (const [company, source] of BOARDS) {
  test(`${source}: ${company}`, async () => {
    const board = await sources.findBoard(company, signal);
    assert.equal(board?.source, source);
    const job = board.jobs.find((candidate) => sources.isInCountry(candidate, "IN"));
    assert.ok(job, "no job in India");
    assert.ok(job.title && job.date && job.url.startsWith("https://"));
    checkText(await sources.readText(job, signal));
    // As after a restart, when only the reference was saved.
    checkText(await createSources({}).readText({ ...job, text: undefined }, signal));
  });
}

test("a company that does not exist has no board", async () => {
  assert.equal(await sources.findBoard("Zzqx Nonexistent Pay", signal), null);
});

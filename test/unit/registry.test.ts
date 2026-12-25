import assert from "node:assert/strict";
import { test } from "node:test";
import { JobRegistry, urlKey } from "../../src/jobs/registry.ts";
import type { SourceJob } from "../../src/types.ts";

const job = (extra: Partial<SourceJob> = {}): SourceJob =>
  ({ title: "Analyst", company: "Acme", location: "Pune", url: "https://a.example/1", source: "web", ...extra });

test("issues J1, J2 and returns the existing job for a known URL", () => {
  const registry = new JobRegistry();
  assert.equal(registry.add(job(), "unconfirmed").id, "J1");
  assert.equal(registry.add(job({ url: "https://a.example/2" }), "unconfirmed").id, "J2");
  assert.equal(registry.add(job({ url: "https://www.a.example/1/?utm_source=x#top" }), "unconfirmed").id, "J1");
  assert.equal(registry.jobs().length, 2);
});

test("keeps URL details that identify a job", () => {
  assert.notEqual(urlKey("https://a.example/jobs?gh_jid=1"), urlKey("https://a.example/jobs?gh_jid=2"));
  assert.equal(urlKey("https://a.example/jobs?b=2&a=1"), urlKey("https://a.example/jobs?a=1&b=2"));
});

test("pasted jobs have no URL and are never merged", () => {
  const registry = new JobRegistry();
  registry.add(job({ url: "", source: "pasted" }), "unconfirmed");
  registry.add(job({ url: "", source: "pasted" }), "unconfirmed");
  assert.equal(registry.jobs().length, 2);
});

test("finds an ID in any letter case, with spaces, or as a number", () => {
  const registry = new JobRegistry();
  registry.add(job(), "unconfirmed");
  for (const id of ["J1", "j1", " J1 ", "J 1", "1"]) assert.equal(registry.get(id)?.id, "J1", id);
  for (const id of ["J2", "", "J", "J11", "https://a.example/1"]) assert.equal(registry.get(id), undefined, id);
});

test("changing a returned job or verdict does not change the registry", () => {
  const registry = new JobRegistry();
  const added = registry.add(job({ date: { value: "2026-12-01", kind: "posted" } }), "unconfirmed");
  added.title = "Changed";
  added.date!.value = "1999-01-01";
  registry.jobs()[0]!.trust = "official";
  registry.setDoor({ jobId: "J1", verdict: "unsure", why: "x", blockers: [] });
  registry.doors()[0]!.verdict = "open";
  assert.equal(registry.get("J1")?.title, "Analyst");
  assert.equal(registry.get("J1")?.date?.value, "2026-12-01");
  assert.equal(registry.get("J1")?.trust, "unconfirmed");
  assert.equal(registry.doors()[0]?.verdict, "unsure");
});

test("a job found again on the company's board becomes official, but a confirmed one stays confirmed", () => {
  const registry = new JobRegistry();
  registry.add(job({ text: "old" }), "unconfirmed");
  const official = registry.add(job({ source: "lever", ref: "acme/1" }), "official");
  assert.deepEqual([official.id, official.trust, official.source, official.ref, official.text], ["J1", "official", "lever", "acme/1", "old"]);
  registry.update("J1", { trust: "confirmed" });
  assert.equal(registry.add(job(), "official").trust, "confirmed");
  assert.equal(registry.add(job(), "unconfirmed").trust, "confirmed");
});

test("updating to another job's URL merges the two", () => {
  const registry = new JobRegistry();
  registry.add(job({ url: "https://repost.example/1" }), "unconfirmed");
  registry.add(job({ url: "https://board.example/1", text: "We need strong SQL" }), "official");
  registry.setDoor({ jobId: "J2", verdict: "open", why: "ok", quote: "strong SQL", blockers: [] });

  const merged = registry.update("J1", { url: "https://board.example/1", trust: "confirmed" });
  assert.equal(merged.text, "We need strong SQL");
  assert.deepEqual(registry.jobs().map(({ id }) => id), ["J1"]);
  assert.deepEqual(registry.doors().map(({ jobId }) => jobId), ["J1"]);
  assert.equal(registry.get("J2")?.id, "J1", "the old ID still works");
  assert.equal(registry.findByUrl("https://repost.example/1")?.id, "J1", "the old link is still known");
  assert.equal(registry.add(job({ url: "https://new.example" }), "unconfirmed").id, "J3", "IDs are not reused");
});

test("a verdict is dropped when the text changes, even if its quote is still there", () => {
  const registry = new JobRegistry();
  registry.add(job({ text: "Must know Tableau well" }), "unconfirmed");
  registry.setDoor({ jobId: "j1", verdict: "closed", why: "x", blockers: [{ type: "skill", needs: "Tableau", quote: "Must know Tableau" }] });
  registry.update("J1", { text: "Must know Tableau well", trust: "confirmed" });
  assert.equal(registry.doors()[0]?.jobId, "J1", "the same text changes nothing");
  registry.update("J1", { text: "Must know Tableau well. Minimum 5 years." });
  assert.equal(registry.doors().length, 0);
});

test("emails and phone numbers are removed, and long fields are cut, on every way in", () => {
  const registry = new JobRegistry();
  const personal = { title: "Analyst, call +91 98765 43210", snippet: "Write to hr@acme.example", text: "Must know SQL. Mail hr@acme.example or call 98765 43210." };
  const isClean = () => assert.doesNotMatch(JSON.stringify(registry.get("J1")), /hr@acme|98765/);
  registry.add(job(personal), "unconfirmed");
  isClean();
  assert.match(registry.get("J1")!.text!, /^Must know SQL\. Mail \[email removed\]/);
  registry.update("J1", personal);
  isClean();
  registry.add(job(personal), "official");
  isClean();
  const long = registry.add(job({ url: "https://a.example/long", title: "T".repeat(5000), company: "C".repeat(5000), snippet: "S".repeat(5000), text: "x".repeat(5000) }), "unconfirmed");
  assert.ok(long.title.length <= 200 && long.company.length <= 100 && long.snippet!.length <= 500);
  assert.equal(long.text!.length, 5000);
});

test("a new verdict replaces the earlier one", () => {
  const registry = new JobRegistry();
  registry.add(job(), "unconfirmed");
  registry.setDoor({ jobId: "J1", verdict: "unsure", why: "a", blockers: [] });
  registry.setDoor({ jobId: "J1", verdict: "open", why: "b", quote: "q", blockers: [] });
  assert.deepEqual(registry.doors().map(({ verdict }) => verdict), ["open"]);
});

test("restore keeps IDs and verdicts and continues numbering", () => {
  const jobs = [{ ...job(), id: "J3", trust: "official" as const }, { ...job({ url: "https://a.example/9" }), id: "J10", trust: "unconfirmed" as const }];
  const registry = JobRegistry.restore(jobs, [{ jobId: "J10", verdict: "unsure", why: "", blockers: [] }]);
  assert.deepEqual(registry.jobs().map(({ id }) => id), ["J3", "J10"]);
  assert.equal(registry.doors()[0]?.jobId, "J10");
  assert.equal(registry.add(job(), "unconfirmed").id, "J3");
  assert.equal(registry.add(job({ url: "https://a.example/new" }), "unconfirmed").id, "J11");
});

test("programming mistakes with unknown IDs are loud", () => {
  const registry = new JobRegistry();
  assert.throws(() => registry.update("J1", {}));
  assert.throws(() => registry.setDoor({ jobId: "J1", verdict: "open", why: "", blockers: [] }));
});

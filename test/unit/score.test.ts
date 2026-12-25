import assert from "node:assert/strict";
import { test } from "node:test";
import { htmlToText, loadLabels } from "../eval/fetch.ts";
import { runEval, type EvalOptions, type Item, type Saved } from "../eval/run.ts";
import { appearsIn, percent, report, score, targets, type Answer, type Label, type Verdict } from "../eval/score.ts";

const label = (id: string, expected: Verdict): Label =>
  ({ id, source: "invented", title: `Job ${id}`, company: "Acme", location: "Pune", expected, line: `line ${id}`, reason: "" });
const answer = (id: string, verdict: Verdict, quotes = [`line ${id}`]): Answer => ({ id, verdict, why: "because", quotes, model: "fake" });
const textsFor = (labels: Label[]) => new Map(labels.map(({ id }) => [id, `Intro. line ${id}. End.`]));

test("quotes match despite spacing, case, quotation marks and dashes, but not despite other changes", () => {
  const text = "You need  “3–5 years”\nof SQL. It’s a must.";
  assert.ok(appearsIn('you need "3-5 years" of sql', text));
  assert.ok(appearsIn("it's a must", text));
  assert.ok(!appearsIn("You need 3-5 years of SQL", text));
  assert.ok(!appearsIn("4-5 years", text));
  assert.ok(!appearsIn("  ", text));
});

test("each measure counts the right postings", () => {
  const labels = [label("a", "open"), label("b", "closed"), label("c", "closed"), label("d", "unsure"), label("e", "open"), label("f", "closed")];
  const answers = [answer("a", "open"), answer("b", "open"), answer("c", "closed", ["line c", "made up"]), answer("d", "closed"), answer("e", "unsure", [])];
  const result = score(labels, answers, textsFor(labels));

  assert.equal(result.checked, 5);
  assert.deepEqual(result.quotesFound, { hits: 4, of: 5 });
  assert.deepEqual(result.accuracy, { hits: 2, of: 4 }, "an 'unsure' answer is left out, a wrong 'closed' is not");
  assert.deepEqual(result.unsure, { hits: 1, of: 5 });
  assert.deepEqual(result.closedMarkedOpen, { hits: 1, of: 2 }, "unchecked postings are not counted");
  assert.deepEqual(result.misses.map((miss) => miss.label.id), ["b", "d", "e"]);
  assert.deepEqual(result.unchecked.map((item) => item.id), ["f"]);
});

test("targets pass and fail at their exact limits", () => {
  const base = score([], [], new Map());
  const met = (changes: Partial<typeof base>) => targets({ ...base, ...changes }).map((row) => row.met);
  assert.deepEqual(met({ quotesFound: { hits: 9, of: 9 }, accuracy: { hits: 17, of: 20 }, unsure: { hits: 1, of: 5 }, closedMarkedOpen: { hits: 1, of: 20 } }), [true, true, true, true]);
  assert.deepEqual(met({ quotesFound: { hits: 8, of: 9 }, accuracy: { hits: 16, of: 20 }, unsure: { hits: 2, of: 9 }, closedMarkedOpen: { hits: 1, of: 19 } }), [false, false, false, false]);
});

test("nothing measured is never reported as a pass", () => {
  const empty = score([label("a", "open")], [], new Map());
  assert.equal(percent(empty.accuracy), null);
  assert.deepEqual(targets(empty).map((row) => row.met), [null, null, null, null]);
  assert.match(report(empty), /not measured/);
  assert.match(report(empty), /Incomplete/);
});

test("the report lists each miss with the expected line and says who wrote the labels", () => {
  const labels = [label("a", "closed")];
  const text = report(score(labels, [answer("a", "open", ["line a"])], textsFor(labels)));
  assert.match(text, /Expected closed, got open/);
  assert.match(text, /Expected line: "line a"/);
  assert.match(text, /drafted by AI/);
});

// ---------- The runner, with a fake agent ----------
const items = (...ids: string[]): Item[] => ids.map((id) => ({ label: label(id, "open"), text: `line ${id}` }));
const empty: Saved = { version: "1", modelCalls: 0, tokens: 0, answers: [] };

function setup(changes: Partial<EvalOptions> = {}) {
  const batches: string[][] = [];
  const saves: Saved[] = [];
  const options: EvalOptions = {
    items: items("a", "b", "c", "d", "e"), saved: empty, batchSize: 2, pauseMs: 0, signal: new AbortController().signal,
    runBatch: async (batch) => {
      batches.push(batch.map((item) => item.label.id));
      return { answers: batch.map((item) => answer(item.label.id, "open")), modelCalls: 3, tokens: 100 };
    },
    save: async (data) => void saves.push(data),
    log: () => {},
    ...changes,
  };
  return { options, batches, saves };
}

test("postings run in batches and are saved after each one", async () => {
  const { options, batches, saves } = setup();
  const result = await runEval(options);
  assert.deepEqual(batches, [["a", "b"], ["c", "d"], ["e"]]);
  assert.deepEqual(saves.map((data) => data.answers.length), [2, 4, 5]);
  assert.equal(result.modelCalls, 9);
  assert.equal(result.tokens, 300);
});

test("a stopped run keeps partial answers and continues with only what is missing", async () => {
  const limited = setup({ runBatch: async (batch) => ({ answers: [answer(batch[0]!.label.id, "open")], modelCalls: 1, tokens: 5, stop: "Free limit reached." }) });
  const first = await runEval(limited.options);
  assert.deepEqual(first.answers.map((item) => item.id), ["a"]);

  const second = setup({ saved: first });
  const done = await runEval(second.options);
  assert.deepEqual(second.batches, [["b", "c"], ["d", "e"]]);
  assert.equal(done.answers.length, 5);
});

test("an answer is dropped when the posting's text has changed", async () => {
  const first = await runEval(setup({ items: items("a") }).options);
  const changed = setup({ items: [{ label: label("a", "open"), text: "a new text" }], saved: first });
  await runEval(changed.options);
  assert.deepEqual(changed.batches, [["a"]]);
});

test("stopping during a pause ends the run at once", async () => {
  const stop = new AbortController();
  const { options, batches } = setup({ pauseMs: 60_000, signal: stop.signal, save: async () => void setTimeout(() => stop.abort(), 5) });
  await runEval(options);
  assert.equal(batches.length, 1);
});

// ---------- The labels themselves ----------
test("the label file is complete, balanced and honest about its author", async () => {
  const labels = await loadLabels();
  const real = labels.filter((item) => item.source !== "invented");
  assert.ok(real.length >= 24);
  assert.equal(new Set(labels.map((item) => item.id)).size, labels.length);
  for (const verdict of ["open", "closed", "unsure"]) assert.ok(labels.some((item) => item.expected === verdict));
  for (const item of real) {
    assert.ok(item.board && item.jobId && item.url?.startsWith("https://"), item.id);
    assert.equal(item.text, undefined, `${item.id}: the full text belongs to the employer`);
  }
  for (const item of labels.filter((entry) => entry.source === "invented")) assert.ok(appearsIn(item.line, item.text!), item.id);
  for (const item of labels.filter((entry) => entry.expected !== "unsure")) assert.ok(item.line, `${item.id} needs a deciding line`);
});

test("HTML becomes readable plain text", () => {
  assert.equal(htmlToText("<h2>Skills</h2><ul><li>SQL &amp; Python</li><li>3&#8211;5&nbsp;years</li></ul><script>x()</script>"), "Skills\n\n- SQL & Python\n\n- 3–5 years");
});

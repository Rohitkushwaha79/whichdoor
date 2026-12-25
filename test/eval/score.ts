// Pure scoring functions. No files, no network and no model, so every rule here can be unit tested.
// The quote check is written again on purpose: a measurement must not rely on the code it measures.

export type Verdict = "open" | "closed" | "unsure";

export interface Label {
  id: string;
  source: "greenhouse" | "lever" | "ashby" | "smartrecruiters" | "invented";
  /** The company's name in the job board's address. */
  board?: string;
  jobId?: string;
  url?: string;
  title: string;
  company: string;
  location: string;
  expected: Verdict;
  /** The short line that decides the verdict. Empty when the posting states nothing useful. */
  line: string;
  reason: string;
  /** Full text, stored for invented postings only. */
  text?: string;
}

/** What the agent decided about one posting. */
export interface Answer {
  id: string;
  verdict: Verdict;
  why: string;
  /** Every quote shown to the user: the supporting line and all blockers. */
  quotes: string[];
  model: string;
}

export interface Rate { hits: number; of: number }

export interface Score {
  total: number;
  checked: number;
  quotesFound: Rate;
  accuracy: Rate;
  unsure: Rate;
  closedMarkedOpen: Rate;
  misses: { label: Label; answer: Answer }[];
  unchecked: Label[];
}

/** Ignores only what the quote check allows: spacing, letter case, quotation marks and dashes. */
export function normalise(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\u2018\u2019\u201a\u201b\u2032`\u00b4]/g, "'")
    .replace(/[\u201c\u201d\u201e\u201f\u2033\u00ab\u00bb]/g, '"')
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/[\u200b-\u200d\ufeff]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function appearsIn(quote: string, text: string): boolean {
  const wanted = normalise(quote);
  return wanted.length > 0 && normalise(text).includes(wanted);
}

/** `texts` holds the full posting text for each label ID. */
export function score(labels: Label[], answers: Answer[], texts: Map<string, string>): Score {
  const byId = new Map(answers.map((answer) => [answer.id, answer]));
  const result: Score = {
    total: labels.length,
    checked: 0,
    quotesFound: { hits: 0, of: 0 },
    accuracy: { hits: 0, of: 0 },
    unsure: { hits: 0, of: 0 },
    closedMarkedOpen: { hits: 0, of: 0 },
    misses: [],
    unchecked: [],
  };

  for (const label of labels) {
    const answer = byId.get(label.id);
    if (!answer) {
      result.unchecked.push(label);
      continue;
    }
    result.checked++;

    for (const quote of answer.quotes) {
      result.quotesFound.of++;
      if (appearsIn(quote, texts.get(label.id) ?? "")) result.quotesFound.hits++;
    }

    result.unsure.of++;
    if (answer.verdict === "unsure") {
      result.unsure.hits++;
    } else {
      // Strict: deciding "open" or "closed" when the label says "unsure" counts as wrong.
      result.accuracy.of++;
      if (answer.verdict === label.expected) result.accuracy.hits++;
    }

    if (label.expected === "closed") {
      result.closedMarkedOpen.of++;
      if (answer.verdict === "open") result.closedMarkedOpen.hits++;
    }

    if (answer.verdict !== label.expected) result.misses.push({ label, answer });
  }
  return result;
}

/** Null when nothing was counted, so an empty run can never look like a pass. */
export function percent({ hits, of }: Rate): number | null {
  return of === 0 ? null : (hits / of) * 100;
}

interface Row { measure: string; rate: Rate; target: string; met: boolean | null }

/** The targets that this test can measure. The README lists them. */
export function targets(result: Score): Row[] {
  const row = (measure: string, rate: Rate, target: string, passes: (value: number) => boolean): Row => {
    const value = percent(rate);
    return { measure, rate, target, met: value === null ? null : passes(value) };
  };
  return [
    row("Shown quotes that exist in the posting", result.quotesFound, "100%", (value) => value === 100),
    row('Verdicts matching the label, excluding "unsure"', result.accuracy, "At least 85%", (value) => value >= 85),
    row('"Unsure" verdicts', result.unsure, "At most 20%", (value) => value <= 20),
    row("Closed jobs wrongly marked open", result.closedMarkedOpen, "At most 1 in 20", (value) => value <= 5),
  ];
}

/** Markdown, so the same text works in the terminal, in a file and in the README. */
export function report(result: Score, note = ""): string {
  const lines = ["# Accuracy test", ""];
  if (note) lines.push(note, "");
  lines.push(
    "Labels were drafted by AI and are awaiting human review.",
    "",
    `Postings checked: ${result.checked} of ${result.total}.${result.checked < result.total ? " **Incomplete: do not publish these numbers.**" : ""}`,
    "",
    "| Measure | Result | Target | Met |",
    "|---|---|---|---|",
  );
  for (const { measure, rate, target, met } of targets(result)) {
    const value = percent(rate);
    const shown = value === null ? "not measured" : `${value.toFixed(1)}% (${rate.hits} of ${rate.of})`;
    lines.push(`| ${measure} | ${shown} | ${target} | ${met === null ? "-" : met ? "Yes" : "No"} |`);
  }

  lines.push("", `## Misses (${result.misses.length})`, "");
  if (result.misses.length === 0) lines.push("None.");
  for (const { label, answer } of result.misses) {
    lines.push(
      `- **${label.id}** ${label.title}, ${label.company}`,
      `  - Expected ${label.expected}, got ${answer.verdict}`,
      `  - Expected line: ${label.line ? `"${label.line}"` : "(none: the posting states nothing useful)"}`,
      `  - Agent quoted: ${answer.quotes.length ? answer.quotes.map((quote) => `"${quote}"`).join("; ") : "(nothing)"}`,
      `  - Agent's reason: ${answer.why}`,
    );
  }
  if (result.unchecked.length) {
    lines.push("", `## Not checked (${result.unchecked.length})`, "", ...result.unchecked.map((label) => `- ${label.id} ${label.title}, ${label.company}`));
  }
  return lines.join("\n") + "\n";
}

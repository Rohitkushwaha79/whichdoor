import assert from "node:assert/strict";
import { test } from "node:test";
import { quoteIsInText } from "../../src/jobs/quote.ts";
import { uncoveredLines } from "../../src/tools/coverage.ts";

/** Checks the lines found, and that each one can be copied back as a valid quote. */
function check(text: string, quotes: string[], expected: string[]) {
  const lines = uncoveredLines(text, quotes);
  assert.deepEqual(lines, expected);
  for (const line of lines) assert.ok(quoteIsInText(line, text), line);
}

test("the reported posting: skipped lines are found", () => {
  const text = `About Peakflo
We have 10+ years of combined experience in finance.
What You'll Do
- Build agents for customers
Requirements
- Experience: 2+ years in software engineering, LLM fine-tuning, and prompt engineering
- Education: Degree in Computer Science
- Technical Skills: Strong proficiency in Python
- Experience with multiple LLM platforms and orchestration frameworks (e.g., LangChain, LlamaIndex)
- Strong knowledge of APIs and Git
Benefits
- Learning budget`;
  check(text, ["2+ years in software engineering", "Degree in Computer Science", "Strong proficiency in Python"], [
    "Experience with multiple LLM platforms and orchestration frameworks (e.g., LangChain, LlamaIndex)",
    "Strong knowledge of APIs and Git",
  ]);
});

for (const heading of [
  "Requirements", "REQUIREMENTS:", "Job Requirements", "**Qualifications**", "## Skills & Experience", "Must have:", "Must-haves", "What you bring", "What you’ll bring:",
  "What we're looking for", "Who you are", "Required Skills", "Education and Experience", "Technical skills:", "What you'll need to succeed", "Minimum Qualifications (all levels)",
]) {
  test(`heading: ${heading}`, () => {
    for (const bullet of ["• ", "- ", "* ", "1. ", ""]) {
      check(`The role\n${bullet}Sell shoes\n${heading}\n${bullet}Good with Tableau\n\n${bullet}Knows Git well\nBenefits\n${bullet}Free lunch`, ["Knows Git well"], ["Good with Tableau"]);
    }
  });
}

for (const heading of ["Nice to have", "Preferred Qualifications:", "Bonus points", "Good to have skills", "Responsibilities", "What you'll do:", "Benefits", "Why join us?", "About Acme", "How to apply"]) {
  test(`not a requirements heading: ${heading}`, () => {
    check(`Requirements\n- Knows Git well\n${heading}\n- Work with Tableau`, ["Knows Git well"], []);
  });
}

test("headings from real postings", () => {
  const bullets = (...lines: string[]) => lines.map((line) => `- ${line}`).join("\n");
  check(`💻 What we’re Looking For:\nWe are seeking a motivated engineer to join our dynamic team.\n💪 What you’ll do\n${bullets("Design prompts")}
🕵️‍♀️ Who we’re looking for\n${bullets("Technical Skills: Strong proficiency in Python", "Familiarity with cloud platforms")}
➕ We’re Particularly Interested In People Who Have:\n${bullets("Experience with LangChain")}\n🙂Benefits :\n${bullets("Career growth")}`,
    ["Strong proficiency in Python"], ["Familiarity with cloud platforms"]);
  check(`Key Responsibilities:\n${bullets("Solve problems")}\nRequired Skills & Abilities:\n${bullets("2-4 years in engineering", "Strong foundation in APIs")}\nNice to Have:\n${bullets("Experience with Docker")}\nWhy Join Refold AI?\n${bullets("Fast growth")}`,
    ["2-4 years in engineering"], ["Strong foundation in APIs"]);
  check(`Requirements\nQualifications & Desired Skills\n${bullets("Knows Git well")}\nBenefits\n${bullets("Lunch")}`, [], ["Knows Git well"]);
  check(`Key Responsibilities\nAgentic Systems & LLM Engineering\n${bullets("Build tools")}
Requirements\nExperience & Mindset\n${bullets("Knows Java")}\nMust-Have Technical Stack\n${bullets("Languages: Python and SQL")}\nDomain Competency (Finance Focus)\n${bullets("Knows finance")}
Nice-to-Haves & Certifications\n${bullets("Azure AI Engineer")}\nWhat This Role Is NOT\n${bullets("Not a research role")}`,
    [], ["Knows Java", "Languages: Python and SQL", "Knows finance"]);
});

test("short lines are covered only by the same line", () => {
  const text = "Requirements\n- SQL\n- R\n- Strong NoSQL knowledge";
  check(text, ["R"], ["SQL", "Strong NoSQL knowledge"]);
  check(text, ["SQL", "R"], ["Strong NoSQL knowledge"]);
  check(text, ["Strong NoSQL knowledge"], ["SQL", "R"]);
  check(text, ["SQL\n- R\n- Strong NoSQL knowledge"], []);
});

test("general qualities and everyday office tools are not raised", () => {
  check("Requirements\n- Great team player, quick learner\n- Problem solving skills\n- Basic proficiency in MS Office / Google Workspace (Sheets, Docs, Slides)\n- Knows Tally\n- Communication and SQL skills", [],
    ["Knows Tally", "Communication and SQL skills"]);
});

test("a heading joined to its first line", () => {
  check("Requirements:Previous experience in retail\nKnows Git well\nResponsibilities:Sell shoes\nClean the shop", [], ["Requirements:Previous experience in retail", "Knows Git well"]);
});

test("a whole posting on one line", () => {
  check("We sell shoes. Requirements: Knows Git well. Good with Tableau. Looker is a plus. Benefits: Free lunch. Nice people.", ["Knows Git well"], ["Good with Tableau."]);
});

test("a posting without headings: only strong wording counts", () => {
  check(`We sell shoes and have 20+ years in the market.
You will talk to customers.
You need 3+ years in sales.
Candidates must have a driving licence.
Proficiency in Tally. Tableau is preferred.
A degree in commerce is required.
2-4 years of experience.
No prior experience required.
We are looking for 5+ years in retail.`, [], [
    "You need 3+ years in sales.", "Candidates must have a driving licence.", "Proficiency in Tally.",
    "A degree in commerce is required.", "2-4 years of experience.", "We are looking for 5+ years in retail.",
  ]);
});

test("strong wording is ignored in optional and company sections", () => {
  check("Nice to have\n- 3+ years in sales\nBenefits\n- 2+ years of service required for a bonus trip", [], []);
});

test("either may contain the other, ignoring spacing, case and dashes", () => {
  const text = "Requirements\n• Strong SQL – and Excel\n• Knows Git well";
  check(text, ["strong sql - and"], ["Knows Git well"]);
  check(text, ["Strong SQL - and Excel\nKnows Git well"], []);
});

test("shows at most 8 lines, clearly worded ones first, and cuts long ones between words", () => {
  const many = Array.from({ length: 12 }, (_, n) => `- Quality number ${n}`);
  const lines = uncoveredLines(`Requirements\n${many.join("\n")}\n- 3+ years in sales`, []);
  assert.equal(lines.length, 8);
  assert.equal(lines[0], "3+ years in sales");
  const long = `Requirements\n- ${"knows many things ".repeat(30)}`;
  const [line] = uncoveredLines(long, []);
  assert.ok(line!.length <= 200 && quoteIsInText(line!, long));
});

test("text without requirements gives nothing", () => {
  for (const text of ["", "\n\n", "We sell shoes.", "Requirements", "Requirements:\nBenefits:"]) check(text, [], []);
});

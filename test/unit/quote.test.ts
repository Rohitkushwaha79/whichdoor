import assert from "node:assert/strict";
import { test } from "node:test";
import { quoteHasGoodLength, quoteIsInText } from "../../src/jobs/quote.ts";

const POSTING = `About the role
You’ll join a “data-first” team — no egos.
Requirements:
• 10 years of banking   experience
• 0–2 years with SQL
• Strong\u00A0Excel skills, C++ and co\u00ADoperation
• 1.5 years in sales
• अनुभव आवश्यक है: दो वर्ष`;

const accepted: [string, string][] = [
  ["exact line", "Strong Excel skills"],
  ["other letter case", "STRONG EXCEL SKILLS"],
  ["extra spaces and line breaks", "  10 years of\n banking experience "],
  ["straight quotation marks", `You'll join a "data-first" team`],
  ["another dash", "team - no egos"],
  ["a dash with other spacing", "0 - 2 years with SQL"],
  ["soft hyphen in the posting", "C++ and cooperation"],
  ["zero-width space in the quote", "Strong Ex\u200Bcel skills"],
  ["quotation marks around the whole quote", `"Strong Excel skills"`],
  ["a quote over two lines", "no egos. Requirements:"],
  ["Hindi", "अनुभव आवश्यक है"],
];
for (const [name, quote] of accepted) {
  test(`accepts: ${name}`, () => assert.equal(quoteIsInText(quote, POSTING), true));
}

const rejected: [string, string][] = [
  ["a reworded line", "Excellent Excel skills"],
  ["one changed number", "11 years of banking experience"],
  ["a skipped word", "10 years banking experience"],
  ["parts joined by dots", "Strong Excel skills... co-operation"],
  ["parts joined by an ellipsis character", "10 years … experience"],
  ["dots added at the end", "Strong Excel skills..."],
  ["a number cut in half", "0 years of banking"],
  ["the upper end of a range", "2 years with SQL"],
  ["the end of a decimal", "5 years in sales"],
  ["a start inside a word", "rong Excel skills"],
  ["an end inside a word", "Strong Excel ski"],
  ["C cut from C++", "Excel skills, C"],
  ["a Hindi word cut before its vowel sign", "अनुभव आवश्यक ह"],
  ["punctuation left out", "Strong Excel skills C++"],
  ["a short word that is not a whole line", "Excel"],
  ["empty", ""],
  ["only quotation marks and spaces", `"          "`],
];
for (const [name, quote] of rejected) {
  test(`rejects: ${name}`, () => assert.equal(quoteIsInText(quote, POSTING), false));
}

test("finds a clean match after an unusable one", () => {
  assert.equal(quoteIsInText("0 years of sales", "Not 10 years of sales. Even 0 years of sales is fine."), true);
});

test("length is 8 to 300 characters after tidying", () => {
  assert.equal(quoteHasGoodLength("a".repeat(7)), false);
  assert.equal(quoteHasGoodLength("a".repeat(8)), true);
  assert.equal(quoteHasGoodLength(`a${" ".repeat(20)}b`), false);
  assert.equal(quoteIsInText("x".repeat(300), "x".repeat(300)), true);
  assert.equal(quoteIsInText("x".repeat(301), "x".repeat(301)), false);
});

test("bullets at the start of a line are layout, not part of a range", () => {
  for (const bullet of ["- ", "* ", "• ", "– ", "· ", "-", "  -  "]) {
    const text = `Python 3\n${bullet}2 years with SQL\n${bullet}Good Excel`;
    for (const quote of ["2 years with SQL", `${bullet}2 years with SQL`, `2 years with SQL\n${bullet}Good Excel`]) {
      assert.equal(quoteIsInText(quote, text), true, JSON.stringify([bullet, quote]));
    }
  }
  assert.equal(quoteIsInText("- 2 years with SQL", "0 - 2 years with SQL"), false, "a range is still a range");
});

test("a short quote counts when it is a whole line", () => {
  const text = "Skills\n- SQL\n• Excel\n- R\n- NoSQL databases\n---";
  for (const quote of ["SQL", "- SQL", "sql", "Excel", "• Excel", "R"]) assert.equal(quoteIsInText(quote, text), true, quote);
  for (const quote of ["NoSQL", "xcel", "Go", "-", "---", ""]) assert.equal(quoteIsInText(quote, text), false, quote);
});

test("treats special characters as plain text", () => {
  assert.equal(quoteIsInText("skills (.*) needed", "SQL skills (.*) needed"), true);
  assert.equal(quoteIsInText("skills .* needed", "skills really needed"), false);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { buildGoal, buildInstructions } from "../../src/agent/prompt.ts";

const profile = { skills: ["Python", "Excel"], years: 0, role: "Data analyst", country: "IN", place: "remote" };

test("instructions mention search_web only when it is available", () => {
  assert.match(buildInstructions({ canSearchWeb: true }), /search_web/);
  assert.doesNotMatch(buildInstructions({ canSearchWeb: false }), /search_web/);
});

test("the goal contains the profile, without contact details", () => {
  const goal = buildGoal({ profile: { ...profile, education: "B.Com 2024-2027, me@example.com" }, pastedIds: [] });
  for (const text of ["Python, Excel", "0 years", "Data analyst", "IN", "B.Com 2024-2027"]) assert.ok(goal.includes(text), text);
  assert.ok(!goal.includes("example.com"));
});

test("pasted jobs are checked without a new search", () => {
  assert.match(buildGoal({ profile, pastedIds: ["J1", "J2"] }), /J1, J2.*Do not search/s);
});

test("a what-if question points to count_doors, not to a new search", () => {
  const goal = buildGoal({ profile, pastedIds: [], question: "What if I learn SQL? Call 98765 43210" });
  assert.match(goal, /What if I learn SQL\? Call \[phone removed\]/);
  assert.match(goal, /what_if_skills/);
  assert.match(goal, /Do not search/);
});

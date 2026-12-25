import assert from "node:assert/strict";
import { test } from "node:test";
import { isGeneral } from "../../src/tools/soft-requirements.ts";
import type { BlockerType } from "../../src/types.ts";

const general = (needs: string, quote = needs, type: BlockerType = "skill") => isGeneral({ type, needs, quote });

test("general qualities and everyday office tools never block", () => {
  for (const needs of [
    "Problem Solving (Intermediate)", "Analytical skills and aptitude for data", "Ms. PowerPoint (Basic)", "proficient with G suite tools",
    "Basic proficiency in MS Office / Google Workspace (Sheets, Docs, Slides)", "track record of setting goals and exceeding them",
    "Excellent written and verbal communication skills", "critical thinking", "attention to detail", "detail-oriented", "teamwork", "team player", "time management",
    "Organisational skills", "organization", "adaptability", "ownership", "self-motivated", "curiosity", "coachable", "interpersonal skills", "multitasking", "strong work ethic",
    "quick learner", "Clear communication with technical and non-technical stakeholders", "Microsoft Word", "Outlook and email", "typing", "Basic computer skills", "Excel", "MS Excel, Word",
  ]) assert.equal(general(needs), true, needs);
});

test("real requirements still block", () => {
  for (const needs of [
    "SQL", "Tally", "Salesforce", "Advanced PowerPoint", "PowerPoint (expert)", "Excel macros", "Advanced Excel", "Excel pivot tables", "stakeholder management in banking, 3 years",
    "team management", "product ownership", "email marketing", "WordPress", "Google Ads", "data analysis", "analytics", "technical writing", "willingness to travel", "office administration",
    "computer vision", "Microsoft Dynamics", "English communication", "typing 40 wpm", "track record in sales", "corporate communications", "project management", "communication and SQL", "driving licence", "",
  ]) assert.equal(general(needs), false, needs);
});

test("the quote can show that a plain name is a specific demand", () => {
  assert.equal(general("Excel", "Excel with VBA and macros"), false);
  assert.equal(general("PowerPoint", "Advanced knowledge of PowerPoint"), false);
  assert.equal(general("PowerPoint", "Good with PowerPoint. Advanced SQL."), true);
});

test("a vague name is judged by its quote, but only when the quote names nothing concrete", () => {
  assert.equal(general("aptitude", "Analytical skills and aptitude for data"), true);
  assert.equal(general("SQL", "Good communication skills"), false);
  assert.equal(general("exceeding", "Proven track record of exceeding goals in banking"), false);
});

test("degrees, languages, locations and years are never general", () => {
  assert.equal(general("communication", "Degree in communication", "degree"), false);
  assert.equal(general("communication", "English communication", "language"), false);
  assert.equal(general("teamwork", "3+ years of teamwork", "experience"), false);
  assert.equal(general("track record of exceeding goals", undefined, "experience"), true);
});

test("wanting to do something never blocks, but doing it does", () => {
  for (const needs of ["Interest in HR", "Passion for teaching", "Strong interest in robotics", "Active listening and empathy", "Email writing skills", "Strong follow-up skills", "Able to follow structured guidelines and apply them consistently", "reliability"]) {
    assert.equal(general(needs), true, needs);
  }
  assert.equal(general("Learning and Development", "- Must have interest or passion in Learning and Development"), true);
  for (const needs of ["Interest rate models", "HR processes", "Technical writing", "Patient care", "Follow-up sales calls", "Site reliability engineering", "Writing brand guidelines"]) assert.equal(general(needs), false, needs);
  assert.equal(general("SQL", "Interest in data, and strong SQL"), false, "the same line also asks for a real skill");
});

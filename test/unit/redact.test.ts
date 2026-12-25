import assert from "node:assert/strict";
import { test } from "node:test";
import { redact, removeKeys } from "../../src/redact.ts";

test("removes emails", () => {
  assert.equal(redact("Write to hr.team+jobs@acme.co.in today"), "Write to [email removed] today");
  assert.equal(redact("mailto:a@b.com, or c@d.org."), "mailto:[email removed], or [email removed].");
});

test("removes phone numbers in Indian and international formats", () => {
  const numbers = [
    "9876543210", "98765 43210", "98765-43210", "+91 98765 43210", "+91-9876543210", "+919876543210", "+91 (98765) 43210",
    "09876543210", "919876543210", "91-9876543210", "987-654-3210", "022-2756 1234", "080-41234567", "+91 22 2756 1234",
    "+1 (415) 555-2671", "(415) 555-2671", "415-555-2671", "+44 20 7946 0958", "0044 20 7946 0958", "+33 1 23 45 67 89", "+65 6123 4567",
  ];
  for (const number of numbers) {
    assert.equal(redact(`Call ${number}.`), "Call [phone removed].", number);
    assert.equal(redact(`Phone:${number}, or visit`), "Phone:[phone removed], or visit", number);
  }
  assert.equal(redact("9876543210/9123456789"), "[phone removed]/[phone removed]");
  assert.equal(redact("9876543210,9123456789"), "[phone removed],[phone removed]");
  assert.equal(redact("+91 98765 43210 2024"), "[phone removed] 2024");
  assert.equal(redact("Contact no. 9876543210"), "Contact no. [phone removed]");
});

test("leaves years, salaries, dates, ranges and IDs alone", () => {
  const safe = [
    "2024-2027", "Batch of 2025/2026", "10-15 LPA", "₹12,00,000", "₹12,00,000 - ₹15,00,000", "₹60000-80000", "Salary 60000-80000",
    "INR 700000 to 900000", "$85,000-$95,000", "2026-12-25", "25-12-2026", "2026-12-25T10:30:00.000Z", "0-2 years", "10+ years", "24/7",
    "J12", "JR-9876543210", "Job ID: 7458839002", "Req 9876543210", "#9876543210", "C++ 2024", "Python 3.12.1", "1,000,000 users",
    "https://boards.greenhouse.io/acme/jobs/7458839002", "https://x.test/?gh_jid=9876543210", "9 AM - 6 PM", "1735112345678",
  ];
  for (const text of safe) assert.equal(redact(text), text);
});

test("removes things shaped like API keys, and nothing similar", () => {
  const keys = ["AIzaSyA-1234567890_abcdef", "AQ.Ab8RN6abcdefgh", "tvly-dev-abcdef123456", "sk-or-v1-0123456789abcdef"];
  for (const key of keys) assert.equal(removeKeys(`key=${key} end`), "key=[key removed] end");
  for (const text of ["risk-based-decision-making-skills", "sk-learn", "task-oriented-and-self-driven", "FAQ.About"]) assert.equal(removeKeys(text), text);
});

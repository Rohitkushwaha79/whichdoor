const URL = /https?:\/\/[^\s"'<>)\]]+/g;
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;

/** Each pattern needs a sign that the digits are a phone number, so that years, salaries and IDs are left alone. */
const PHONE = new RegExp(
  [
    String.raw`(?:\+|\b00)91(?:[ .-]{0,3}\d){10}`, // +91 98765 43210
    String.raw`(?:\+|\b00)\d{1,3}(?:[ .-]?\(?\d{1,5}\)?){2,5}`, // +1 (415) 555-2671, 0044 20 7946 0958
    String.raw`(?:\b0|\b91[ -]?)[6-9]\d{9}`, // Indian mobile with an attached prefix: 09876543210
    String.raw`(?:\b(?:0|91)[ -]?)?\b[6-9]\d{4}[ -]?\d{5}`, // Indian mobile: 98765 43210
    String.raw`\b[6-9]\d{2}[ -]\d{3}[ -]\d{4}`, // 987-654-3210
    String.raw`\b0\d{2,4}[ -]\d{3,4}[ -]?\d{4}`, // Indian landline: 022-2756 1234
    String.raw`(?:\(\d{3}\) ?|\b\d{3}[.-])\d{3}[.-]\d{4}`, // (415) 555-2671
  ].map((pattern) => `(?:${pattern})`).join("|"),
  "g",
);

const BEFORE_AN_ID = /(?:\b(?:id|ref|reference|req|requisition|job|code)|#)\W{0,4}$/i;
const BEFORE_MONEY = /(?:[₹$€£]|\b(?:rs|inr|usd)\.?) ?$/i;
/** The digits continue a word, a longer number, or an ID such as JR-9876543210. */
const PART_BEFORE = /(?:\w|(?:^|\D)\d{1,6}[.,/-]|\b[A-Z]{1,5}-)$/;
const PART_AFTER = /^(?:\w|[.-]\d|,\d{2,3}\b)/;
const ROUND_RANGE = /^\d+00[ -]\d+00$/; // 60000-80000 is a salary

/** Removes email addresses and phone numbers. */
export function redact(text: string): string {
  let result = "";
  let end = 0;
  // Links are kept as they are, because the numbers in them are job IDs.
  for (const link of text.matchAll(URL)) {
    result += removePhones(text.slice(end, link.index)) + link[0];
    end = link.index + link[0].length;
  }
  return (result + removePhones(text.slice(end))).replace(EMAIL, "[email removed]");
}

function removePhones(text: string): string {
  return text.replace(PHONE, (match: string, offset: number) => {
    const before = text.slice(Math.max(0, offset - 16), offset);
    const after = text.slice(offset + match.length);
    const digits = match.replace(/\D/g, "").length;
    if (match.startsWith("+")) return digits >= 8 && !/\w$/.test(before) ? "[phone removed]" : match;

    const partOfSomethingElse = PART_BEFORE.test(before) || PART_AFTER.test(after);
    const isPhone = digits >= 10 && digits <= 15 && !partOfSomethingElse
      && !ROUND_RANGE.test(match) && !BEFORE_AN_ID.test(before) && !BEFORE_MONEY.test(before);
    return isPhone ? "[phone removed]" : match;
  });
}

const API_KEY = /(?<![\w-])(?:AIza[\w-]{8,}|AQ\.[\w.-]{8,}|tvly-[\w-]{6,}|sk-[\w-]{16,})/g;

/** Removes anything shaped like an API key. */
export function removeKeys(text: string): string {
  return text.replace(API_KEY, "[key removed]");
}

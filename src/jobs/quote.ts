/** Shorter quotes prove nothing, unless they are a whole line such as "- SQL". Longer ones are not one requirement. */
export const QUOTE_LENGTH = { min: 8, max: 300 } as const;

/** Soft hyphens, zero-width characters and text-direction marks: present in web pages, never visible. */
const INVISIBLE = /[\u00AD\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/g;
const QUOTATION_MARKS = /["'`\u00B4\u00AB\u00BB\u2018-\u201F\u2032\u2033\u2039\u203A\uFF02\uFF07]/g;
const DASHES = /[\u2010-\u2015\u2212\uFE58\uFE63\uFF0D]/g;
/** List markers are layout, not words. Without this, "Python 3\n- 2 years" would read as the range "3-2 years". */
const LINE_START_BULLETS = /^[^\S\n]*(?:[-*\u2022\u00B7]+[^\S\n]*)+/gm;
const WORD = /[\p{L}\p{M}\p{N}_]/u;
const DIGIT = /\p{N}/u;

/**
 * Whether the AI really copied this quote from the posting. Only differences nobody can see or would care about
 * are ignored: spacing, letter case, and the style of quotation marks and dashes.
 */
export function quoteIsInText(quote: string, text: string): boolean {
  const wanted = normaliseQuote(quote);
  if (!hasGoodLength(wanted)) return isWholeLine(wanted, text);

  const source = normalise(text);
  for (let start = source.indexOf(wanted); start !== -1; start = source.indexOf(wanted, start + 1)) {
    if (!cutsAWord(source, start) && !cutsAWord(source, start + wanted.length)) return true;
  }
  return false;
}

function isWholeLine(wanted: string, text: string): boolean {
  return wanted.length < QUOTE_LENGTH.min && WORD.test(wanted) && text.split(/[\r\n]+/).some((line) => normaliseQuote(line) === wanted);
}

export function quoteHasGoodLength(quote: string): boolean {
  return hasGoodLength(normaliseQuote(quote));
}

function hasGoodLength(normalised: string): boolean {
  return normalised.length >= QUOTE_LENGTH.min && normalised.length <= QUOTE_LENGTH.max;
}

function normalise(text: string): string {
  return text
    .normalize("NFC")
    .replace(INVISIBLE, "")
    .replace(QUOTATION_MARKS, "'")
    .replace(DASHES, "-")
    .replace(LINE_START_BULLETS, "")
    .replace(/\s+/g, " ")
    // "0 – 2 years" and "0-2 years" differ only in spacing.
    .replace(/ ?- ?/g, "-")
    .toLowerCase()
    .trim();
}

/** Models often wrap a quote in quotation marks of their own. */
export function normaliseQuote(quote: string): string {
  return normalise(quote).replace(/^'+|'+$/g, "").trim();
}

/**
 * Whether splitting the text here would change what it says: "0 years" inside "10 years",
 * "2 years" inside "0-2 years", "5 years" inside "1.5 years", or "C" inside "C++".
 */
function cutsAWord(text: string, at: number): boolean {
  const before = text[at - 1] ?? "";
  const after = text[at] ?? "";
  if (WORD.test(before) && (WORD.test(after) || after === "+" || after === "#")) return true;
  const isNumberJoin = (char: string) => char === "-" || char === "." || char === ",";
  if (DIGIT.test(after) && isNumberJoin(before) && DIGIT.test(text[at - 2] ?? "")) return true;
  return DIGIT.test(before) && isNumberJoin(after) && DIGIT.test(text[at + 1] ?? "");
}

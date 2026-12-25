import { normaliseQuote, QUOTE_LENGTH } from "../jobs/quote.ts";
import { isGeneralLine } from "./soft-requirements.ts";

const MAX_LINES = 8;
const MAX_LINE_CHARS = 200;

/**
 * Lines that look like must-haves and that no quote covers, word for word.
 * This only points the AI at lines it may have skipped. It never decides what a line means or whether it is met,
 * so a wrong guess costs one extra call and never a wrong verdict.
 */
export function uncoveredLines(text: string, quotes: string[]): string[] {
  const covered = quotes.flatMap((quote) => [quote, ...quote.split(/[\r\n]+/)]).map(normaliseQuote).filter(Boolean);
  const missed = new Map<string, { line: string; strong: boolean }>();
  for (const found of requirementLines(text)) {
    const key = normaliseQuote(found.line);
    if (key && !covered.some((quote) => isSameLine(quote, key)) && !isGeneralLine(found.line)) missed.set(key, found);
  }
  const lines = [...missed.values()];
  // With too many to show, clearly worded requirements matter most.
  if (lines.length > MAX_LINES) lines.sort((a, b) => Number(b.strong) - Number(a.strong));
  return lines.slice(0, MAX_LINES).map(({ line }) => quotable(line));
}

/** Either may be part of the other. Very short texts must be equal, because "R" and "SQL" are part of many other words. */
function isSameLine(quote: string, line: string): boolean {
  if (quote === line) return true;
  return (line.length >= QUOTE_LENGTH.min && quote.includes(line)) || (quote.length >= QUOTE_LENGTH.min && line.includes(quote));
}

/** What the lines under a heading are about. "duties" may still contain a clear requirement; the last two never do. */
type Section = "requirements" | "duties" | "optional" | "company";

function* requirementLines(text: string): Generator<{ line: string; strong: boolean }> {
  let section: Section = "duties";
  for (const { line, isBullet, introducesList } of readableLines(text)) {
    const { label, rest } = splitLabel(line);
    const looksLikeHeading = !isBullet && (introducesList || rest === "");
    const heading = isBullet && rest ? undefined : headingSection(label, rest !== undefined, looksLikeHeading);
    if (heading) section = heading;
    if (heading && !rest) continue;

    const plain = simplify(line);
    if (OPTIONAL.test(plain)) continue;
    const strong = STRONG.test(plain) && !NOT_NEEDED.test(plain) && !ABOUT_COMPANY.test(plain);
    // A subheading we do not know, such as "Domain Knowledge", belongs to the section it is in.
    if (looksLikeHeading && !strong && isShort(label)) continue;
    // A bullet such as "Technical Skills: Python" is a requirement wherever it stands.
    const labelled = isBullet && rest !== undefined && headingSection(label, true, false) === "requirements";
    if ((section === "requirements" && (strong || !INTRODUCTION.test(plain))) || (section === "duties" && (strong || labelled))) yield { line, strong };
  }
}

const BULLET = /^(?:[-*•·●▪◦‣–—✓✔➢]+\s*|\d{1,2}[.)]\s+)/;

/** One sentence at a time, because one line can hold a must-have and a nice-to-have. */
function* readableLines(text: string): Generator<{ line: string; isBullet: boolean; introducesList: boolean }> {
  const lines = text.split(/[\r\n]+|\s+(?=[•●▪➢])/).map((line) => line.trim()).filter(Boolean);
  for (const [index, line] of lines.entries()) {
    // "**Skills**" is bold text, not a bullet.
    const bullet = /^\*\*/.test(line) ? undefined : BULLET.exec(line)?.[0];
    const body = line.slice(bullet?.length ?? 0);
    const introducesList = bullet === undefined && BULLET.test(lines[index + 1] ?? "");
    // The three characters before the dot keep "e.g. Python" and "Sr. Analyst" together.
    for (const sentence of body.split(/(?<=[\p{L}\d)%+]{3}[.;!?])\s+(?=\p{Lu})/u)) {
      if (sentence.trim()) yield { line: sentence.trim(), isBullet: bullet !== undefined, introducesList };
    }
  }
}

/** "Skills: Python" gives the label "Skills" and the rest "Python". `rest` is undefined without a colon. */
function splitLabel(line: string): { label: string; rest?: string } {
  const [, label, rest] = /^([^:]{2,60}):(?!\/\/)[\s*_]*(.*)$/.exec(line) ?? [];
  return label === undefined ? { label: line } : { label, rest };
}

const NAMED = "(?:requirements?|qualifications?|must[- ]haves?|skills?|skill ?sets?|education|experience|eligibility(?: criteria)?|profile|background|competenc(?:y|ies)|expertise|knowledge|certifications?)";
const KIND = "(?:(?:job|key|basic|minimum|core|technical|required|essential|mandatory|your|the|our|candidate|role|position|professional|educational|academic|work|relevant|general|other|soft) )*";
const REQUIREMENTS = new RegExp(`^${KIND}${NAMED}(?:(?: ?[,&/] ?| and | )${KIND}${NAMED})*(?: (?:required|needed))?$`);
const REQUIREMENT_PHRASES =
  /^(?:what you(?:'ll| will|'ve)? (?:bring|need|have|got)\b|what we(?:'re| are)? (?:look|seek|expect|need|want)|who (?:you are|are you|we(?:'re| are) looking for)|about you\b|(?:our |the )?ideal candidate|you(?:'ll| will| should| must)? (?:have|bring|need|are)$|you(?: might| may|'re| are) (?:be )?(?:a (?:good |great )?fit|right for))/;
const OPTIONAL = /\b(?:preferred|preferably|nice[- ]to[- ]haves?|a (?:\w+ )?plus|bonus|good[- ]to[- ]haves?|desirable|desired|optional|(?:particularly|especially) interested|an? (?:added )?advantage)\b/;
const COMPANY =
  /^(?:about (?!the (?:role|job|position)|this (?:role|job|position)|you\b|\d)|(?:our |the |key )?(?:benefits|perks|culture|mission|values|company|compensation|salary|ctc)\b|what (?:we (?:offer|do|provide)|you(?:'ll| will)? get)|what's in it|why\b|who we are|how (?:to apply|we)|pay(?: range)?$|interview|hiring process|application process|equal|diversity|disclaimer|next steps)/;
const DUTIES =
  /^(?:about (?:the|this) |(?:(?:key|your|main|job|the|core|primary|roles?|and|&) )*(?:responsibilit|duties|tasks|overview|summary|description)|(?:the |your )?role$|what you(?:'ll| will)? (?:do|be doing|work on|learn|own|build)|you will$|you'll$|in this role|what this (?:role|job)|your success|performance|as an? |day[- ]to[- ]day|your impact|location|job type|employment|department|industry|shift|schedule|working hours|posted|openings)/;

/** Used only where the layout already shows a heading, because these words are common in ordinary lines too. */
const LOOSE_REQUIREMENTS = /\b(?:requirements?|required|qualifications?|must[- ]haves?|skills?|experience|education|competenc(?:y|ies)|criteria)\b/;

function isShort(label: string): boolean {
  return label.split(/\s+/).length <= 9 && !/[.;]$/.test(label.trim());
}

/** Undefined when the text is not a heading we know. */
function headingSection(label: string, hasColon: boolean, looksLikeHeading: boolean): Section | undefined {
  if (!isShort(label)) return undefined;
  // Some postings put an emoji before each heading.
  const full = simplify(label).replace(/[*_#]/g, "").replace(/^[^\p{L}\d]+/u, "");
  const name = full.replace(/\([^)]*\)/g, "").replace(/[\s:.!?…-]+$/, "").replace(/\s+/g, " ").trim();
  if (!name) return undefined;
  if (OPTIONAL.test(full) && (hasColon || looksLikeHeading || name.split(" ").length <= 4)) {
    // "Qualifications & Desired Skills" holds must-haves too. "Preferred Skills" and "Skills (preferred)" do not.
    const first = full.split(/\s*[&/,+]\s*|\s+and\s+/)[0] ?? "";
    return REQUIREMENTS.test(first) || first === "required" ? "requirements" : "optional";
  }
  if (REQUIREMENTS.test(name) || REQUIREMENT_PHRASES.test(name)) return "requirements";
  if (COMPANY.test(name)) return "company";
  if (DUTIES.test(name)) return "duties";
  if (looksLikeHeading && LOOSE_REQUIREMENTS.test(name)) return "requirements";
  return undefined;
}

const STRONG =
  /\bmust[- ]have\b|\bmust (?:be|know|possess|hold)\b|\brequire[sd]\b|\bmandatory\b|\b(?:minimum|at least)(?: of)? \d|\d\s*\+\s*(?:years?|yrs?)\b|\d\s*(?:-|to)\s*\d+\s*(?:years?|yrs?)\b|\d (?:years?|yrs?)'? (?:of )?(?:[\w-]+ ){0,3}experience\b|\bproficien(?:cy|t) (?:in|with)\b|\bdegree in\b|\b(?:bachelor|master)'?s?\b.*\bdegree\b/;
/** Sentences that present the job, which some postings put under "What we're looking for". */
const INTRODUCTION = /^(?:we|in this role|you(?:'ll| will)|as an?)\b/;
const NOT_NEEDED = /\b(?:no|not|isn't|without)\b.{0,40}\brequired\b/;
/** "We have 10+ years in the market", but not "We are looking for 3+ years". */
const ABOUT_COMPANY = /^(?!.*\b(?:you|your|looking for|seeking|candidates?|applicants?)\b).*\b(?:we|we've|we're|our|founded)\b/;

function simplify(text: string): string {
  return text.toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/[\u2010-\u2015]/g, "-").trim();
}

/** The AI may copy this line as a quote, so it is cut only where a word ends and nothing is added. */
function quotable(line: string): string {
  return line.length <= MAX_LINE_CHARS ? line : line.slice(0, MAX_LINE_CHARS).replace(/\S+$/, "").trimEnd();
}

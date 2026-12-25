import type { Blocker } from "../types.ts";

/** Nobody can check these from a profile, and postings list them for almost every job. */
const GENERAL_QUALITIES = new RegExp(`\\b(?:${[
  "communications?", "communicat(?:e|or)", "problem[- ]solv(?:ing|er)", "(?:analytical|critical|logical) (?:thinking|reasoning|mindset)", "analytical", "aptitude",
  "attention to detail", "detail[- ]orient(?:ed|ation)", "team ?work(?:ing)?", "team[- ]player", "collaborat(?:ion|ive)", "time[- ]management",
  "organi[sz]ation(?:al)?", "(?:well[- ])?organi[sz]ed", "adaptab(?:le|ility)", "flexib(?:le|ility)", "ownership", "(?:self[- ])?motivat(?:ed|ion)", "self[- ]starter",
  "curio(?:us|sity)", "coachab(?:le|ility)", "interpersonal", "multi[- ]?task(?:ing)?", "work ethic", "positive attitude", "(?:quick|fast) learner", "willingness to learn",
  "eager(?:ness)? to learn", "(?:active )?listening", "empath(?:y|etic)", "patien(?:t|ce)", "organi[sz]ing", "follow[- ]?ups?", "accuracy", "reliab(?:le|ility)", "follow(?:ing)? (?:structured |written |clear )?(?:guidelines|instructions|directions)", "track record", "goals?", "goal[- ]oriented",
].join("|")})\\b`, "g");

const OFFICE_TOOLS = new RegExp(`\\b(?:${[
  "(?:ms|microsoft)\\.? office(?: suite)?(?: 365)?", "office 365", "google workspace", "g[- ]?suite", "google (?:docs|sheets|slides|drive|calendar)", "gmail", "outlook",
  "power ?point", "word(?: processing)?", "docs", "sheets", "slides", "excel", "spreadsheets?", "e-?mails?", "typing", "(?:basic )?computer (?:skills|literacy|knowledge|proficiency)",
].join("|")})\\b`, "g");

const ADVANCED = "(?:advanced|expert\\w*|master\\w*)";
const SPECIFIC_EXCEL = /\b(?:macros?|vba|pivots?|[vx]-?lookups?|formulas?|power query|model?ling)\b/;

/** Wanting to do something is not a skill, so "interest in HR" never blocks. "Interest rate models" is still a real one. */
const INTEREST = /^\W*(?:(?:must|should|have|has|having|an?|keen|strong|genuine|deep|real|be) )*(?:interest(?:ed)?|passion(?:ate)?|enthusias(?:m|tic))(?: (?:or|and) (?:interest|passion|enthusiasm))? (?:in|for|about)\b/;

/** Words that add nothing of their own. A word that is not here, such as "sales" or "SQL", makes the requirement a real one. */
const FILLER = new Set((
  "a an and or the of in on with for to as at your our you is are be have has using use etc other such both " +
  "basic intermediate good strong great excellent exceptional outstanding solid clear effective high highly proven demonstrated skill skills skilled able ability abilities apply them consistently proficiency proficient " +
  "knowledge familiarity familiar understanding working level sense soft tools tool applications apps software suite ms microsoft google " +
  "written writing verbal oral spoken setting meeting achieving exceeding them success technical non data team teams people client clients customer customers stakeholders colleagues"
).split(" "));

/**
 * Whether a requirement is only a general quality, such as teamwork, or an everyday office tool, such as basic PowerPoint.
 * Such a requirement never closes a door. It must consist of nothing else, so "team management" and "email marketing" are real.
 */
export function isGeneral({ type, needs, quote }: Blocker): boolean {
  if (type === "degree" || type === "language" || type === "location") return false;
  const [name, line] = [needs.toLowerCase(), quote.toLowerCase()];
  if (type === "experience" && /\d/.test(line)) return false;
  if (INTEREST.test(name) || (INTEREST.test(line) && !/[,;.]\s*\w/.test(line))) return true;

  const left = realWords(name);
  // The quote decides only for a name made of the quote's own words. "SQL" with a quote about teamwork stays real.
  const isJustThat = left?.length === 0 || (realWords(line)?.length === 0 && (left ?? wordsOf(name)).every((word) => wordsOf(line).includes(word)));
  return isJustThat && name.trim() !== "" && !demandsMore(name, line);
}

/** Whether a whole posting line is only about general qualities and everyday tools. */
export function isGeneralLine(line: string): boolean {
  return isGeneral({ type: "other", needs: line, quote: line });
}

/** The words that name something concrete. Undefined when the text mentions no general quality or everyday tool at all. */
function realWords(text: string): string[] | undefined {
  const rest = text.replace(OFFICE_TOOLS, " ").replace(GENERAL_QUALITIES, " ");
  return rest === text ? undefined : wordsOf(rest).filter((word) => !FILLER.has(word));
}

function wordsOf(text: string): string[] {
  return text.match(/[\p{L}\p{N}+#]+/gu) ?? [];
}

/** "Advanced PowerPoint" and "Excel with macros" are real skills, even if the AI only wrote "PowerPoint" or "Excel". */
function demandsMore(name: string, line: string): boolean {
  const both = `${name}\n${line}`;
  return (name.match(OFFICE_TOOLS) ?? []).some((tool) => {
    if (/excel|spreadsheet/.test(tool) && SPECIFIC_EXCEL.test(both)) return true;
    const literal = tool.replace(/\./g, "\\.");
    return new RegExp(`\\b${ADVANCED}[^\\w.;\\n]+(?:\\w+[^\\w.;\\n]+){0,3}${literal}|${literal}[^\\w.;\\n]+${ADVANCED}`).test(both);
  });
}

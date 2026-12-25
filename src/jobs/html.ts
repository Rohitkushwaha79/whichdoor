/**
 * HTML to plain text without a DOM, so it works the same in Node and in the browser.
 * The result is only ever shown as text. It is not a sanitiser for HTML that will be rendered.
 */

/** Their contents are never text for a reader. */
const HIDDEN = new Set(["script", "style", "template", "noscript", "head", "svg", "iframe", "textarea"]);
/** Followed by an empty line. */
const PARAGRAPH = new Set(["p", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "table", "blockquote", "pre"]);
/** Starts on a new line. */
const LINE = new Set(["br", "hr", "div", "section", "article", "header", "footer", "main", "tr", "dl", "dt", "dd"]);

export function htmlToText(html: string): string {
  let out = "";
  let at = 0;
  while (at < html.length) {
    const open = findTag(html, at);
    // Line breaks in the source mean nothing in HTML. Only tags break lines.
    out += decodeEntities(html.slice(at, open).replace(/\s+/g, " "));
    if (open === html.length) break;

    if (html.startsWith("<!--", open)) {
      at = after(html, "-->", open + 4);
      continue;
    }
    const end = tagEnd(html, open);
    const [, slash, rawName = ""] = /^<(\/?)([a-z][a-z0-9]*)?/i.exec(html.slice(open, open + 20)) ?? [];
    const name = rawName.toLowerCase();
    at = end;
    if (HIDDEN.has(name) && !slash && html[end - 2] !== "/") {
      at = skipElement(html, name, end);
    } else if (name === "li") {
      out += slash ? "\n" : "\n- ";
    } else if (PARAGRAPH.has(name)) {
      out += "\n\n";
    } else if (LINE.has(name)) {
      out += "\n";
    } else if (name === "td" || name === "th") {
      out += " ";
    }
  }
  return tidy(out);
}

/** Cleans spacing in text that is already plain. */
export function tidy(text: string): string {
  return text
    .replace(/[\u200b\u2060\ufeff\u00ad]/g, "")
    .replace(/\r\n?/g, "\n")
    .replace(/[^\S\n]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    // A paragraph inside a list item belongs on the same line as its dash.
    .replace(/^-\n+(?!-)/gm, "- ")
    // A dash with nothing after it.
    .replace(/^-$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    // No empty line between two list items.
    .replace(/^(- .*)\n\n(?=- )/gm, "$1\n")
    .trim();
}

/** The next "<" that really starts a tag, so "< 5 years" stays text. */
function findTag(html: string, from: number): number {
  const tag = /<[a-z/!?]/gi;
  tag.lastIndex = from;
  return tag.exec(html)?.index ?? html.length;
}

/** The position after a tag's ">", ignoring any ">" inside a quoted attribute. */
function tagEnd(html: string, open: number): number {
  for (let i = open + 1; i < html.length; i++) {
    if (html[i] === ">") return i + 1;
    if (html[i] === "=" && /["']/.test(html[i + 1] ?? "")) {
      const close = html.indexOf(html[i + 1]!, i + 2);
      if (close < 0) return html.length;
      i = close;
    }
  }
  return html.length;
}

function skipElement(html: string, name: string, from: number): number {
  const close = new RegExp(`</${name}\\b[^>]*>`, "gi");
  close.lastIndex = from;
  return close.exec(html) ? close.lastIndex : html.length;
}

function after(html: string, mark: string, from: number): number {
  const found = html.indexOf(mark, from);
  return found < 0 ? html.length : found + mark.length;
}

const NAMED: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ensp: " ", emsp: " ", thinsp: " ",
  ndash: "–", mdash: "—", lsquo: "‘", rsquo: "’", sbquo: "‚", ldquo: "“", rdquo: "”", bdquo: "„",
  bull: "•", middot: "·", hellip: "…", prime: "′", Prime: "″", laquo: "«", raquo: "»",
  copy: "©", reg: "®", trade: "™", sect: "§", para: "¶", deg: "°", ordm: "º", ordf: "ª",
  euro: "€", pound: "£", yen: "¥", cent: "¢", times: "×", divide: "÷", plusmn: "±", minus: "−",
  le: "≤", ge: "≥", ne: "≠", asymp: "≈", rarr: "→", larr: "←", frac12: "½", frac14: "¼", frac34: "¾",
  szlig: "ß", aelig: "æ", AElig: "Æ", oslash: "ø", Oslash: "Ø", shy: "", zwnj: "", zwj: "", iexcl: "¡", iquest: "¿",
};
const ACCENTS: Record<string, string> = {
  acute: "\u0301", grave: "\u0300", circ: "\u0302", uml: "\u0308", tilde: "\u0303", cedil: "\u0327", ring: "\u030a", caron: "\u030c",
};

export function decodeEntities(text: string): string {
  return text.replace(/&(?:#(x[0-9a-f]+|\d+)|([a-z][a-z0-9]*));/gi, (whole, code?: string, name?: string) => {
    if (code) return fromCode(code[0]?.toLowerCase() === "x" ? parseInt(code.slice(1), 16) : Number(code));
    const known = NAMED[name!];
    if (known !== undefined) return known;
    // "eacute" is "e" plus an accent, which saves listing every accented letter.
    const accented = /^([a-z])(acute|grave|circ|uml|tilde|cedil|ring|caron)$/i.exec(name!);
    return accented ? (accented[1]! + ACCENTS[accented[2]!]).normalize("NFC") : whole;
  });
}

function fromCode(code: number): string {
  if (code === 0xa0) return " ";
  // Old Windows documents use these numbers for curly quotes and dashes. Browsers do the same.
  if (code >= 0x80 && code <= 0x9f) return new TextDecoder("windows-1252").decode(Uint8Array.of(code));
  const valid = code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff);
  return valid ? String.fromCodePoint(code) : "";
}

/** A problem the user can fix. The message is shown as it is. */
export class ResumeError extends Error {}

const MAX_BYTES = 5_000_000;
const MAX_PAGES = 12;
/** Less than this means that a PDF holds pictures of text, such as a scan. */
const MIN_CHARS = 120;

/** Reads the text of a PDF, Word or text file. Everything happens on the user's computer. */
export async function readResume(file: File): Promise<string> {
  if (file.size > MAX_BYTES) throw new ResumeError("This file is larger than 5 MB. Choose a smaller one.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const text = tidy(await readBytes(bytes, file.name.toLowerCase()));
  if (text.length < MIN_CHARS) {
    throw new ResumeError("There is hardly any text in this file. If it is a scan or a picture, use the original PDF or Word file.");
  }
  return text;
}

/** The first bytes say what a file really is, whatever its name claims. */
async function readBytes(bytes: Uint8Array, name: string): Promise<string> {
  const start = new TextDecoder("latin1").decode(bytes.subarray(0, 1024));
  if (start.includes("%PDF-")) return readPdf(bytes);
  if (start.startsWith("PK")) return readDocx(bytes);
  if (name.endsWith(".txt") || name.endsWith(".md")) return new TextDecoder().decode(bytes);
  throw new ResumeError("WhichDoor can read PDF, Word (.docx) and text files. Save your resume as one of these and try again.");
}

async function readPdf(data: Uint8Array): Promise<string> {
  // Loaded only when needed, because it is larger than the rest of the extension.
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  // Outside the extension, as in the tests, the reader finds its own worker.
  if (globalThis.location?.protocol === "chrome-extension:") pdfjs.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL("pdf.worker.min.mjs");
  const task = pdfjs.getDocument({ data, useSystemFonts: true });
  try {
    const pdf = await task.promise;
    const pages: string[] = [];
    for (let n = 1; n <= Math.min(pdf.numPages, MAX_PAGES); n++) {
      const { items } = await (await pdf.getPage(n)).getTextContent();
      pages.push(items.map((item) => ("str" in item ? item.str + (item.hasEOL ? "\n" : "") : "")).join(""));
    }
    return pages.join("\n\n");
  } catch (error) {
    if ((error as Error).name === "PasswordException") throw new ResumeError("This PDF has a password. Save a copy without one and try again.");
    throw new ResumeError("This PDF could not be read. Try saving it again, or use a Word file.");
  } finally {
    await task.destroy();
  }
}

/** A .docx file is a zip archive. The text is in one of its files, word/document.xml. */
async function readDocx(bytes: Uint8Array): Promise<string> {
  const xml = await unzip(bytes, "word/document.xml").catch(() => undefined);
  if (!xml) throw new ResumeError("This Word file could not be read. Save it again as .docx, or as a PDF.");
  return xml
    .replace(/<w:(?:br|cr)\b[^>]*>|<\/w:p>/g, "\n")
    .replace(/<w:tab\b[^>]*>|<\/w:tc>/g, " ")
    .replace(/<w:(?:instrText|delText)\b[\s\S]*?<\/w:(?:instrText|delText)>/g, "") // field codes and deleted text
    .replace(/<[^>]+>/g, "")
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
}

/** Unpacks one file of a zip archive as text, or returns undefined when it is not there. */
async function unzip(bytes: Uint8Array, wanted: string): Promise<string | undefined> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // The list of files is found from the end of the archive.
  let end = bytes.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) return undefined;

  let at = view.getUint32(end + 16, true);
  for (let left = view.getUint16(end + 10, true); left > 0 && view.getUint32(at, true) === 0x02014b50; left--) {
    const nameLength = view.getUint16(at + 28, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength));
    if (name === wanted) {
      const compressed = view.getUint16(at + 10, true) === 8;
      const size = view.getUint32(at + 20, true);
      const header = view.getUint32(at + 42, true);
      const start = header + 30 + view.getUint16(header + 26, true) + view.getUint16(header + 28, true);
      const packed = bytes.slice(start, start + size);
      return compressed ? inflate(packed) : new TextDecoder().decode(packed);
    }
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  return undefined;
}

async function inflate(packed: Uint8Array<ArrayBuffer>): Promise<string> {
  const reader = new Blob([packed]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  const decoder = new TextDecoder();
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    text += decoder.decode(value, { stream: true });
    // A tiny file can unpack to gigabytes.
    if (text.length > MAX_BYTES * 2) throw new Error("too large");
  }
}

const tidy = (text: string): string =>
  text.replace(/\r\n?/g, "\n").replace(/[\u00a0\t]/g, " ").replace(/[\u200b\u00ad\ufeff]/g, "").replace(/ {2,}/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim();

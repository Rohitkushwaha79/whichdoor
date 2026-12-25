// Downloads the full text of every labelled posting to test/eval/cache/, which git ignores,
// because the text belongs to the employers. Run: node test/eval/fetch.ts
// It uses its own small fetch and HTML code, so it stays independent of the product code it measures.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { appearsIn, type Label } from "./score.ts";

export const LABELS_FILE = new URL("./labels.json", import.meta.url);
export const CACHE = new URL("./cache/", import.meta.url);
const TIMEOUT_MS = 20_000;
const AT_ONCE_PER_SOURCE = 4;

export interface Posting { id: string; text: string; fetchedAt: string }

/** The posting is gone from the board. Different from a network failure, which is worth retrying. */
class Gone extends Error {}

export async function loadLabels(): Promise<Label[]> {
  return JSON.parse(await readFile(LABELS_FILE, "utf8")).postings;
}

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", ndash: "–", mdash: "—", bull: "•", hellip: "…" };

function decodeEntities(text: string): string {
  return text.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (whole, hex, decimal, name) => {
    if (name) return NAMED[name.toLowerCase()] ?? whole;
    const code = hex ? parseInt(hex, 16) : Number(decimal);
    return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

export function htmlToText(html: string): string {
  const text = html
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, "")
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<br\b[^>]*>|<\/(p|div|li|ul|ol|h[1-6]|tr)>/gi, "\n")
    .replace(/<[^>]+>/g, "");
  return tidy(decodeEntities(text));
}

function tidy(text: string): string {
  return text.replace(/[^\S\n]+/g, " ").replace(/ ?\n ?/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

async function getJson(url: string): Promise<any> {
  const response = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (response.status === 404 || response.status === 410) throw new Gone();
  if (!response.ok) throw new Error(`status ${response.status}`);
  return response.json();
}

/** Ashby has no address for a single job, so the whole board is fetched once and shared. */
const ashbyBoards = new Map<string, Promise<any>>();

async function fetchText({ source, board, jobId }: Label): Promise<string> {
  switch (source) {
    case "greenhouse": {
      const job = await getJson(`https://boards-api.greenhouse.io/v1/boards/${board}/jobs/${jobId}`);
      return htmlToText(decodeEntities(job.content)); // Greenhouse escapes the HTML itself
    }
    case "lever": {
      const job = await getJson(`https://api.lever.co/v0/postings/${board}/${jobId}?mode=json`);
      const lists = (job.lists ?? []).map((list: any) => `${list.text}\n${htmlToText(list.content)}`);
      return tidy([job.descriptionPlain, ...lists, job.additionalPlain].filter(Boolean).join("\n\n"));
    }
    case "smartrecruiters": {
      const job = await getJson(`https://api.smartrecruiters.com/v1/companies/${board}/postings/${jobId}`);
      if (job.active === false) throw new Gone();
      const sections: { title?: string; text?: string }[] = Object.values(job.jobAd?.sections ?? {});
      return tidy(sections.filter((part) => part.text).map((part) => `${part.title}\n${htmlToText(part.text!)}`).join("\n\n"));
    }
    case "ashby": {
      const url = `https://api.ashbyhq.com/posting-api/job-board/${board}`;
      if (!ashbyBoards.has(url)) ashbyBoards.set(url, getJson(url));
      const job = (await ashbyBoards.get(url)).jobs.find((item: any) => item.id === jobId);
      if (!job) throw new Gone();
      return tidy(job.descriptionPlain ?? htmlToText(job.descriptionHtml ?? ""));
    }
    case "invented":
      throw new Error("invented postings are stored in labels.json");
  }
}

async function main(): Promise<void> {
  const labels = (await loadLabels()).filter((label) => label.source !== "invented");
  await mkdir(CACHE, { recursive: true });
  const lines: string[] = [];
  let saved = 0;

  const queues = Map.groupBy(labels, (label) => label.source);
  await Promise.all([...queues.values()].flatMap((queue) =>
    Array.from({ length: AT_ONCE_PER_SOURCE }, async () => {
      for (let label = queue.shift(); label; label = queue.shift()) {
        const name = `${label.id}  ${label.title}, ${label.company}`;
        try {
          const text = await fetchText(label);
          const posting: Posting = { id: label.id, text, fetchedAt: new Date().toISOString() };
          await writeFile(new URL(`${label.id}.json`, CACHE), JSON.stringify(posting, null, 2));
          saved++;
          if (label.line && !appearsIn(label.line, text)) lines.push(`LINE GONE     ${name}: read it again and update its label`);
        } catch (error) {
          lines.push(error instanceof Gone
            ? `DISAPPEARED   ${name}: any saved copy still works, or replace it`
            : `FAILED        ${name}: ${(error as Error).message}. Try again.`);
        }
      }
    })));

  for (const line of lines.sort()) console.log(line);
  console.log(`${saved} of ${labels.length} postings saved, ${lines.length} need attention.`);
  if (lines.length) process.exitCode = 1;
}

if (import.meta.main) await main();

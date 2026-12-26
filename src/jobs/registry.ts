import type { Door, Job, SourceJob, Trust } from "../types.ts";
import { redact } from "../redact.ts";

/**
 * The single record of every job and verdict in a run. It issues the IDs the AI uses, so the AI
 * can only ever refer to a job that a real source returned.
 *
 * Everything handed out is a copy: changes go through `update` and `setDoor` only.
 */
export class JobRegistry {
  #jobs = new Map<string, Job>();
  #doors = new Map<string, Door>();
  #idByUrl = new Map<string, string>();
  /** IDs of jobs that turned out to be another job, so an ID the AI already saw keeps working. */
  #mergedInto = new Map<string, string>();
  #lastNumber = 0;

  /** Keeps saved IDs, and continues numbering after the highest one. */
  static restore(jobs: Job[], doors: Door[]): JobRegistry {
    const registry = new JobRegistry();
    for (const job of jobs) {
      registry.#save(structuredClone(job));
      registry.#lastNumber = Math.max(registry.#lastNumber, Number(job.id.slice(1)) || 0);
    }
    for (const door of doors) registry.setDoor(door);
    return registry;
  }

  /** Returns the existing job when the URL is already known. */
  add(job: SourceJob, trust: Trust): Job {
    const known = this.findByUrl(job.url);
    if (known) {
      // A web result can point straight at the company's board. Once the board itself lists it, it is official.
      if (trust === "official" && known.trust === "unconfirmed") {
        return this.update(known.id, { ...job, text: job.text ?? known.text, trust });
      }
      return known;
    }
    this.#lastNumber += 1;
    const added: Job = { ...clean(job), id: `J${this.#lastNumber}`, trust };
    this.#save(added);
    return structuredClone(added);
  }

  get(id: string): Job | undefined {
    const job = this.#jobs.get(this.#resolve(id));
    return job && structuredClone(job);
  }

  findByUrl(url: string): Job | undefined {
    const id = this.#idByUrl.get(urlKey(url));
    return id ? this.get(id) : undefined;
  }

  /**
   * If the new URL belongs to another job, the two are the same job and become one under `id`.
   * A verdict is dropped when the text changes. Its quotes may still be there, but the new text may demand more.
   */
  update(id: string, patch: Partial<SourceJob> & { trust?: Trust }): Job {
    const job = this.#jobs.get(this.#resolve(id));
    if (!job) throw new Error(`Cannot update unknown job ${id}`);

    const updated: Job = { ...job, ...clean(patch), id: job.id };
    const twinId = this.#idByUrl.get(urlKey(updated.url));
    const judgedText = twinId && twinId !== job.id ? this.#absorb(twinId, updated) ?? job.text : job.text;
    this.#save(updated);

    if (updated.text !== judgedText) this.#doors.delete(job.id);
    return structuredClone(updated);
  }

  jobs(): Job[] {
    return structuredClone([...this.#jobs.values()]);
  }

  doors(): Door[] {
    return structuredClone([...this.#doors.values()]);
  }

  /** Replaces any earlier verdict for the same job. */
  setDoor(door: Door): void {
    const jobId = this.#resolve(door.jobId);
    if (!this.#jobs.has(jobId)) throw new Error(`Cannot record a verdict for unknown job ${door.jobId}`);
    this.#doors.set(jobId, { ...structuredClone(door), jobId });
  }

  /** The old URL stays known as well, so finding the same repost again does not create a new job. */
  #save(job: Job): void {
    this.#jobs.set(job.id, job);
    if (job.url) this.#idByUrl.set(urlKey(job.url), job.id);
  }

  /** The twin's verdict wins. Returns the text it was based on, if there is one. */
  #absorb(twinId: string, job: Job): string | undefined {
    const twin = this.#jobs.get(twinId);
    if (!twin) return undefined;
    job.text ??= twin.text;
    job.ref ??= twin.ref;

    const door = this.#doors.get(twinId);
    if (door) this.#doors.set(job.id, { ...door, jobId: job.id });
    this.#doors.delete(twinId);
    this.#jobs.delete(twinId);

    for (const [url, id] of this.#idByUrl) if (id === twinId) this.#idByUrl.set(url, job.id);
    for (const [from, to] of this.#mergedInto) if (to === twinId) this.#mergedInto.set(from, job.id);
    this.#mergedInto.set(twinId, job.id);
    return door && twin.text;
  }

  /** Small models write "j4", "J4 ", "J4." or just "4". */
  #resolve(id: string): string {
    const tidy = id.replace(/\s+|[.,;:]+$/g, "").toUpperCase().replace(/^(?=\d+$)/, "J");
    return this.#mergedInto.get(tidy) ?? tidy;
  }
}

/** Two links that differ only in tracking details lead to the same posting. */
export function urlKey(link: string): string {
  if (!URL.canParse(link)) return link.trim();
  const url = new URL(link);
  for (const name of [...url.searchParams.keys()]) {
    if (/^(utm_.*|gclid|fbclid|gh_src|lever-source.*)$/i.test(name)) url.searchParams.delete(name);
  }
  url.searchParams.sort();
  return `${url.hostname.replace(/^www\./, "")}${url.pathname.replace(/\/+$/, "")}${url.search}`;
}

const MAX_CHARS = { title: 200, company: 100, location: 200, snippet: 500 } as const;

/**
 * Removes contact details and cuts oversized fields. Done here, on the only way in,
 * so that the text the AI reads and the text its quotes are checked against are always the same.
 */
function clean<T extends Partial<SourceJob>>(job: T): T {
  const result = structuredClone(job);
  for (const field of ["title", "snippet", "text"] as const) {
    if (result[field] !== undefined) result[field] = redact(result[field]);
  }
  for (const field of ["title", "company", "location", "snippet"] as const) {
    if (result[field] !== undefined) result[field] = result[field].slice(0, MAX_CHARS[field]);
  }
  return result;
}

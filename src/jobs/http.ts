import { SourceError } from "../types.ts";

const MAX_PER_HOST = 4;
/** Two tries of this length still fit inside the time limit of one tool. */
const TIMEOUT_MS = 7_000;
/** How long to leave a service alone after a 429 that does not say. */
const DEFAULT_WAIT_MS = 30_000;

export interface Http {
  /** Identical GETs are answered from memory. A GET that times out is tried once more. */
  getJson<T>(url: string, signal: AbortSignal): Promise<T>;
  postJson<T>(url: string, body: unknown, headers: Record<string, string>, signal: AbortSignal): Promise<T>;
}

export interface HttpOptions { fetch?: typeof fetch; timeoutMs?: number }

export function createHttp({ fetch: customFetch, timeoutMs = TIMEOUT_MS }: HttpOptions = {}): Http {
  // Browsers throw "Illegal invocation" when fetch is called without its owner.
  const doFetch = customFetch ?? globalThis.fetch.bind(globalThis);
  const cache = new Map<string, unknown>();
  const queues = new Map<string, Queue>();
  const blockedUntil = new Map<string, number>();

  async function request(url: string, init: RequestInit, hasKey: boolean, signal: AbortSignal): Promise<unknown> {
    const { host } = new URL(url);
    let queue = queues.get(host);
    if (!queue) queues.set(host, (queue = new Queue(MAX_PER_HOST)));

    await queue.enter(signal);
    try {
      if (Date.now() < (blockedUntil.get(host) ?? 0)) throw rateLimited(host);
      // The clock starts here, so time spent queueing does not count against the service.
      const timeout = AbortSignal.timeout(timeoutMs);
      try {
        const response = await doFetch(url, { ...init, credentials: "omit", signal: AbortSignal.any([signal, timeout]) });
        if (response.ok) return await response.json();
        if (response.status === 429) blockedUntil.set(host, Date.now() + waitMs(response));
        throw statusError(host, response.status, await response.text(), hasKey);
      } catch (error) {
        // The user pressed Stop. That is not a fault of the service, so it must not look like one.
        if (signal.aborted) throw signal.reason;
        if (error instanceof SourceError) throw error;
        if (timeout.aborted) throw new TimeoutError("source_down", `${host} did not answer within ${timeoutMs / 1000} seconds.`);
        if (error instanceof SyntaxError) throw new SourceError("source_down", `${host} sent a reply that could not be read.`);
        throw new SourceError("source_down", `${host} could not be reached.`);
      }
    } finally {
      queue.leave();
    }
  }

  return {
    async getJson<T>(url: string, signal: AbortSignal) {
      signal.throwIfAborted();
      if (!cache.has(url)) {
        const load = () => request(url, {}, false, signal);
        // Some job boards are slow once and quick the next time.
        cache.set(url, await load().catch((error) => (error instanceof TimeoutError ? load() : Promise.reject(error))));
      }
      return cache.get(url) as T;
    },
    async postJson<T>(url: string, body: unknown, headers: Record<string, string>, signal: AbortSignal) {
      const init = { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) };
      return (await request(url, init, true, signal)) as T;
    },
  };
}

class TimeoutError extends SourceError {}

/** Lets a fixed number of tasks run at once. The rest wait in order. */
class Queue {
  #free: number;
  #waiting: (() => void)[] = [];

  constructor(size: number) {
    this.#free = size;
  }

  async enter(signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    if (this.#free > 0) {
      this.#free--;
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const start = () => {
        signal.removeEventListener("abort", cancel);
        resolve();
      };
      const cancel = () => {
        this.#waiting.splice(this.#waiting.indexOf(start), 1);
        reject(signal.reason);
      };
      this.#waiting.push(start);
      signal.addEventListener("abort", cancel, { once: true });
    });
  }

  leave(): void {
    const next = this.#waiting.shift();
    // The place passes straight to the next task, so the count stays the same.
    if (next) next();
    else this.#free++;
  }
}

function statusError(host: string, status: number, body: string, hasKey: boolean): SourceError {
  if (status === 429) return rateLimited(host);
  if (status === 404) return new SourceError("not_found", `${host} has nothing at that address.`);
  // 432 and 433 are Tavily's plan limits. Serper is believed to answer 400 "Not enough credits".
  if (status === 432 || status === 433 || (status === 400 && /credits/i.test(body))) {
    return new SourceError("quota_reached", `The allowance for ${host} has been used up.`);
  }
  if (hasKey && (status === 401 || status === 403)) return new SourceError("bad_key", `${host} did not accept the key.`);
  return new SourceError("source_down", `${host} answered with error ${status}.`);
}

const rateLimited = (host: string) => new SourceError("rate_limited", `${host} is receiving too many requests.`);

function waitMs(response: Response): number {
  const seconds = Number(response.headers.get("retry-after"));
  return seconds > 0 ? seconds * 1000 : DEFAULT_WAIT_MS;
}

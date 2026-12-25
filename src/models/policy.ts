import { redact, removeKeys } from "../redact.ts";
import { ModelError, type ModelAdapter, type ModelChoice, type ModelReply } from "../types.ts";

const RETRY_WAIT_MS = 3_000;
const FAILURES_BEFORE_BACKUP = 2;
const MAX_FAILURES = 4;
const MAX_LIMIT_WAIT_MS = 30_000;
/** Replies usually take 2 to 8 seconds. After this, asking again is quicker than waiting. */
const REQUEST_TIMEOUT_MS = 25_000;

export type ModelRequest = Omit<Parameters<ModelAdapter["next"]>[0], "model" | "apiKey">;

export interface ModelCaller {
  /** The model in use now. It changes when a backup takes over, and does not change back. */
  readonly current: ModelChoice;
  /** Gets one reply, retrying and switching models when needed. Throws when nothing is left to try. */
  ask(request: ModelRequest): Promise<ModelReply>;
}

export function createModelCaller(models: ModelChoice[], notify: (text: string) => void): ModelCaller {
  let index = 0;
  const current = (): ModelChoice => {
    const choice = models[index];
    if (!choice) throw new ModelError("key", "No AI model is set up. Add a key in Settings.");
    return choice;
  };

  /** Moves to the next model, or returns false when there is none. */
  function useBackup(reason: string): boolean {
    if (index + 1 >= models.length) return false;
    index++;
    notify(`${reason} Trying the backup model.`);
    return true;
  }

  async function ask(request: ModelRequest): Promise<ModelReply> {
    let failures = 0;
    let failuresOfThisModel = 0;
    let waitedForLimit = false;

    for (;;) {
      const choice = current();
      try {
        const call = choice.adapter.next({ ...request, model: choice.id, apiKey: choice.apiKey });
        return await abortable(call, request.signal);
      } catch (cause) {
        if (request.signal.aborted) throw cause;
        const error = cause instanceof ModelError ? cause : new ModelError("other", String(cause));
        const service = serviceName(choice.id);
        failures++;
        failuresOfThisModel++;
        if (error.kind === "key" || error.kind === "offline" || failures >= MAX_FAILURES) throw forUser(error, service);

        if (error.kind === "busy") {
          if (failuresOfThisModel >= FAILURES_BEFORE_BACKUP && useBackup(`${service} is busy.`)) {
            failuresOfThisModel = 0;
            continue;
          }
          notify(`${service} is busy. Trying again in 3 seconds.`);
          await pause(RETRY_WAIT_MS, request.signal);
          continue;
        }

        const reason = error.kind === "limit" ? `${service}'s free limit was reached.` : `${service} returned an error.`;
        if (useBackup(reason)) {
          failuresOfThisModel = 0;
          continue;
        }
        const wait = error.kind === "limit" ? retryAfterMs(error.message) : undefined;
        if (wait === undefined || wait > MAX_LIMIT_WAIT_MS || waitedForLimit) throw forUser(error, service);
        waitedForLimit = true;
        notify(`${reason} Trying again in ${Math.ceil(wait / 1000)} seconds.`);
        await pause(wait, request.signal);
      }
    }
  }

  return { get current() { return current(); }, ask };
}

const serviceName = (modelId: string): string => (modelId.startsWith("gemini") ? "Gemini" : "OpenRouter");

/** Replaces a provider's technical message with one the user can act on. */
function forUser(error: ModelError, service: string): ModelError {
  const saved = "Your results so far are saved.";
  const text = {
    busy: `${service} is still busy. Try again in a few minutes. ${saved}`,
    limit: `You've reached ${service}'s free limit. ${saved}`,
    key: `${service} didn't accept this key. Check it in Settings.`,
    offline: `You're offline. ${saved}`,
    other: `${service} returned an error: ${removeKeys(redact(error.message)).slice(0, 200)} ${saved}`,
  }[error.kind];
  return new ModelError(error.kind, text);
}

/** Reads "retry in 12.5s", "retry in 1m3s" or "retry in 800ms" from a limit message. */
export function retryAfterMs(message: string): number | undefined {
  const match = /retry (?:in|after) (?:(\d+)h)?(?:(\d+)m(?!s))?(?:([\d.]+)\s*(ms|s))?/i.exec(message);
  if (!match || (!match[1] && !match[2] && !match[3])) return undefined;
  const [, hours = "0", minutes = "0", amount = "0", unit = "s"] = match;
  return Number(hours) * 3_600_000 + Number(minutes) * 60_000 + Number(amount) * (unit.toLowerCase() === "ms" ? 1 : 1000);
}

/** Rejects as soon as `signal` aborts, even when the work itself ignores the signal. */
export function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason);
    if (signal.aborted) stop();
    signal.addEventListener("abort", stop, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}

async function pause(ms: number, signal: AbortSignal): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await abortable(new Promise<void>((resolve) => { timer = setTimeout(resolve, ms); }), signal);
  } finally {
    clearTimeout(timer);
  }
}

/** Sends JSON to a model service and turns every kind of failure into a ModelError. Used by both adapters. */
export async function postJson(url: string, headers: Record<string, string>, body: unknown, signal: AbortSignal): Promise<unknown> {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  let response: Response;
  let text: string;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.any([signal, timeout]),
    });
    text = await response.text();
  } catch (error) {
    if (signal.aborted) throw error;
    if (timeout.aborted) throw new ModelError("busy", "The model took too long to answer.");
    throw new ModelError("offline", String(error));
  }

  const data = parseJson(text);
  if (response.ok && data !== undefined) return data;
  throw errorFromStatus(response.ok ? 502 : response.status, errorMessage(data) || response.statusText);
}

export function errorFromStatus(status: number, message: string): ModelError {
  const detail = message || `HTTP ${status}`;
  if (status === 401 || status === 403 || /api key not valid|api_key_invalid/i.test(detail)) return new ModelError("key", detail);
  if (status === 429 || status === 402) return new ModelError("limit", detail);
  if (status === 408 || status >= 500) return new ModelError("busy", detail);
  return new ModelError("other", detail);
}

function errorMessage(data: unknown): string {
  // Google sometimes wraps the error object in an array.
  const body = (Array.isArray(data) ? data[0] : data) as { error?: { message?: unknown } } | undefined;
  return typeof body?.error?.message === "string" ? body.error.message : "";
}

function parseJson(text: string): unknown {
  try { return JSON.parse(text); } catch { return undefined; }
}

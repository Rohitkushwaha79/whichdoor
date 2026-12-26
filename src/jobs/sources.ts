import type { JobSources } from "../types.ts";
import { SourceError } from "../types.ts";
import { findBoard, readBoardJob } from "./boards.ts";
import { searchHimalayas } from "./himalayas.ts";
import { createHttp } from "./http.ts";
import { isLocationInCountry } from "./location.ts";
import { readWebPage, searchWeb } from "./web.ts";

export interface SourcesOptions { tavilyKey?: string; serperKey?: string; fetch?: typeof fetch }

/** The one door to all job sources. The rest of the app never sees how each service works. */
export function createSources({ tavilyKey, serperKey, fetch }: SourcesOptions): JobSources {
  const http = createHttp({ fetch });
  const keys = { tavilyKey: tavilyKey?.trim(), serperKey: serperKey?.trim() };

  return {
    canSearchWeb: Boolean(keys.tavilyKey || keys.serperKey),
    searchRemote: (query, signal) => searchHimalayas(http, query, signal),
    findBoard: (company, signal) => findBoard(http, company, signal),
    searchWeb: (query, signal, posted) => searchWeb(http, keys, query, signal, posted),
    async readText(job, signal) {
      signal.throwIfAborted();
      const text = job.text || (job.source === "web" ? await readWebPage(http, keys, job.url, signal) : await readBoardJob(http, job, signal));
      if (!text) throw new SourceError("not_found", "This posting has no text.");
      return text;
    },
    isInCountry: (job, country) => isLocationInCountry(job.location, country),
  };
}

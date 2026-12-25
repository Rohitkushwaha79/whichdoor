/** The product name lives here and in manifest.json only, so it is easy to change. */
export const APP_NAME = "WhichDoor";

export const LIMITS = {
  /** Model calls in one run. */
  maxTurns: 14,
  /** Postings opened with read_job in one run. */
  maxReads: 12,
  /** Whole run. */
  runMs: 4 * 60_000,
  /** One tool call. */
  toolMs: 15_000,
  /** Characters of a posting sent to the model. */
  jobChars: 8_000,
  /** Rejected quotes for one job before it is recorded as unsure. */
  maxBadQuotes: 2,
} as const;

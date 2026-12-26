import type { Job, Run } from "../types.ts";

/** Reading these again would fail in the same way. */
const UNREADABLE = new Set(["cannot_read_page", "not_found", "filtered_out"]);

/** Jobs that a run found but did not check, so that a later run can go on with them. */
export function unopenedJobs({ jobs, doors, steps }: Pick<Run, "jobs" | "doors" | "steps">): Job[] {
  const done = new Set(doors.map((door) => door.jobId));
  for (const { tool, input, result } of steps) {
    if (tool === "read_job" && !result.ok && UNREADABLE.has(result.error.code)) done.add(String((input as { job_id?: unknown }).job_id));
  }
  return jobs.filter((job) => !done.has(job.id));
}

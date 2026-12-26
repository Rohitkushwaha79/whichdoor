// A scripted stand-in for src/agent/start.ts, used only by the browser test. The role picks the script.
import type { StartOptions } from "../../src/agent/start.ts";
import { ModelError, type AgentEvent, type Door, type EndedBy, type Job, type Run, type Step, type ToolResult } from "../../src/types.ts";

const day = (ago: number) => new Date(Date.now() - ago * 86_400_000 - 3_600_000).toISOString();
const ok = (data: unknown): ToolResult => ({ ok: true, data });
const fail = (code: string, message: string, hint: string): ToolResult => ({ ok: false, error: { code, message, hint } });

const JOBS: Job[] = [
  { id: "J1", title: "Associate, Reporting", company: "Blue Mart", location: "Pune", url: "https://boards.greenhouse.io/bluemart/jobs/1", source: "greenhouse", trust: "official", date: { value: day(9), kind: "posted" }, pay: "₹4.5 to 6 lakh a year", text: "Recent graduates are welcome to apply." },
  { id: "J2", title: "Data Analyst", company: "Acme Pay", location: "Remote, India", url: "https://himalayas.app/companies/acme-pay/jobs/data-analyst", source: "himalayas", trust: "confirmed", date: { value: day(3), kind: "updated" }, text: "At least three years of hands-on experience" },
  { id: "J3", title: "Junior Insights Analyst", company: "Kite & Co", location: "Remote, India", url: "https://himalayas.app/companies/kite/jobs/insights", source: "himalayas", trust: "unconfirmed", date: { value: day(1), kind: "updated" }, text: "Strong working knowledge of SQL is a must" },
  { id: "J4", title: "<img src=x onerror=\"window.hacked=1\">Operations Trainee", company: "<script>window.hacked=1</script>Northwind", location: "Bengaluru", url: "javascript:window.hacked=1", source: "web", trust: "unconfirmed", text: "x" },
  { id: "J5", title: "Pasted job", company: "", location: "", url: "", source: "pasted", trust: "unconfirmed", text: "We are looking for someone who enjoys numbers" },
  { id: "J6", title: "MIS Executive", company: "Harbour Foods", location: "Mumbai", url: "https://jobs.lever.co/harbour/6", source: "lever", trust: "official", date: { value: day(130), kind: "posted" }, text: "0 to 2 years of experience, freshers can apply" },
  { id: "J7", title: "Reporting Analyst", company: "Tallwood", location: "Remote, India", url: "https://himalayas.app/companies/tallwood/jobs/7", source: "himalayas", trust: "unconfirmed", date: { value: day(20), kind: "updated" } },
];

const DOORS: Record<string, Door> = {
  J1: { jobId: "J1", verdict: "open", why: "It welcomes recent graduates, and you have the Excel it asks for.", quote: "Recent graduates with strong Excel skills are welcome to apply", blockers: [], met: [
    { type: "experience", needs: "Recent graduate", quote: "Recent graduates with strong Excel skills are welcome to apply" },
    { type: "language", needs: "English", quote: "Fluent written English is required" }] },
  J2: { jobId: "J2", verdict: "closed", why: "It needs three years of experience.", blockers: [
    { type: "experience", needs: "3 years", quote: "At least three years of hands-on experience in an analytics role" },
    { type: "skill", needs: "SQL", quote: "You write complex SQL queries every day" }],
    met: [{ type: "skill", needs: "Python", quote: "Working knowledge of Python" }] },
  J3: { jobId: "J3", verdict: "closed", why: "SQL is required.", blockers: [{ type: "skill", needs: "SQL", quote: "Strong working knowledge of SQL is a must" }] },
  J4: { jobId: "J4", verdict: "closed", why: "x", blockers: [{ type: "degree", needs: "B.Tech <b>only</b>", quote: "Only B.Tech graduates <script>window.hacked=1</script> will be considered" }] },
  J5: { jobId: "J5", verdict: "unsure", why: "The posting never says what experience or skills it needs.", quote: "We are looking for someone who enjoys numbers", blockers: [] },
  J7: { jobId: "J7", verdict: "closed", why: "It needs two more skills.", blockers: [
    { type: "skill", needs: "SQL", quote: "Hands-on SQL is essential" }, { type: "skill", needs: "Tableau", quote: "You build dashboards in Tableau" }] },
  J6: { jobId: "J6", verdict: "open", why: "It accepts freshers, and you know Excel.", quote: "0 to 2 years of experience, freshers can apply", blockers: [] },
};

type ToolAction = { why: string; tool: string; input: Record<string, unknown>; result: ToolResult; jobs?: string[]; door?: string };
type Action = ToolAction | { notice: string };
const read = (id: string, why: string): ToolAction => ({ why, tool: "read_job", input: { job_id: id }, result: ok({ job_id: id, text: "The full posting. ".repeat(40) }) });
const check = (id: string): ToolAction => {
  const { verdict, blockers, met = [], why } = DOORS[id]!;
  return { why, tool: "check_door", input: { job_id: id, requirements: [...met.map((item) => ({ ...item, met: true })), ...blockers.map((item) => ({ ...item, met: false }))], ...(verdict === "unsure" && { unclear: why }) }, result: ok({ job_id: id, recorded: verdict }), door: id };
};

const NORMAL: Action[] = [
  { why: "Start with the exact role you want, at entry level.", tool: "search_jobs", input: { query: "data analyst", country: "IN", level: "Entry-level" }, result: ok({ total: 400, jobs: [{ id: "J2" }, { id: "J3" }, { id: "J7" }] }), jobs: ["J2", "J3", "J7"] },
  read("J2", "The title fits, so I'll check what it really asks for."),
  check("J2"),
  { why: "Employers may use other titles for the same work.", tool: "search_jobs", input: { query: "junior data insights ninja", country: "IN", level: "Entry-level" }, result: fail("no_results", "No jobs matched 'junior data insights ninja'.", "Use a shorter, more common title, or set level to 'any'.") },
  { why: "That title was too unusual, so I'll look at a company that hires graduates.", tool: "find_company_jobs", input: { company: "Blue Mart", title_filter: "reporting" }, result: ok({ board: "https://boards.greenhouse.io/bluemart", jobs: [{ id: "J1" }] }), jobs: ["J1"] },
  { notice: "Gemini is busy. Trying the backup model." },
  read("J1", "Reporting work is close to data analysis, and the title sounds junior."),
  check("J1"),
  check("J7"),
  read("J3", "This one is junior and remote."),
  check("J3"),
  { why: "Office jobs in India may only appear on the wider web.", tool: "search_web", input: { query: "operations trainee fresher <b>Bengaluru</b>" }, result: ok({ jobs: [{ id: "J4" }, { id: "J6" }] }), jobs: ["J4", "J6"] },
  { why: "This looks like a repost, so I'll look for the official one.", tool: "find_company_jobs", input: { company: "Harbour Foods", confirm_job_id: "J6" }, result: ok({ company: "Harbour Foods", confirmation: { job_id: "J6", result: "confirmed" }, jobs: [] }) },
  check("J4"),
  check("J6"),
  { ...check("J5"), jobs: ["J5"] },
  { why: "Count every door before I finish.", tool: "count_doors", input: {}, result: ok({ open: 2, closed: 4, unsure: 1 }) },
];
const WHAT_IF: Action[] = [{ why: "Recount the closed doors as if you knew SQL.", tool: "count_doors", input: { what_if_skills: ["SQL"] },
  result: ok({ open: 2, closed: 4, unsure: 1, what_if: { would_open: 1, newly_opened: [{ id: "J3", title: "Junior Insights Analyst" }], stay_closed: 2, still_blocked_by: { experience: 1, degree: 1 } } }) }];

const SCRIPTS: Record<string, { actions: Action[]; ended: EndedBy; problem?: string; summary: string }> = {
  normal: { actions: NORMAL, ended: "finished", summary: "**Two doors are open today.** Blue Mart and Harbour Foods both take freshers.\n\nExperience blocks you more often than skills. SQL is the skill that comes up most." },
  whatif: { actions: WHAT_IF, ended: "finished", summary: "Learning SQL would open one more door, at Kite & Co. Acme Pay would still need three years of experience." },
  more: { actions: [read("J3", "This one is junior and remote."), check("J3"), check("J7")], ended: "finished", summary: "Two more doors were checked, and both are closed." },
  "Night watch analyst": { actions: NORMAL.slice(0, 5), ended: "error", problem: "You've reached Gemini's free limit. Your results so far are saved.", summary: "" },
  "Busy analyst": { actions: NORMAL.slice(0, 3), ended: "limit", problem: "The agent reached its time limit.", summary: "One door is closed so far." },
  "Quantum poet": { actions: NORMAL.slice(3, 4), ended: "finished", summary: "" },
};

const pause = (ms: number, signal: AbortSignal) => new Promise<void>((resolve) => {
  if (signal.aborted) return resolve();
  const timer = setTimeout(resolve, ms);
  signal.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
});

export async function startRun({ profile, settings, signal, onEvent, pasted = [], whatIf, more }: StartOptions): Promise<Run> {
  const page = globalThis as unknown as { fakeDelay?: number; lastStart?: unknown; starts?: number };
  page.starts = (page.starts ?? 0) + 1;
  const previous = (whatIf ?? more)?.previous;
  page.lastStart = { profile, pasted, question: whatIf?.question, previous: previous?.id, more: Boolean(more) };
  if (settings.geminiKey === "wrong-key") throw new ModelError("key", "Gemini didn't accept this key. Check it in Settings.");
  const delay = page.fakeDelay ?? 20;
  const script = whatIf ? SCRIPTS.whatif! : more ? SCRIPTS.more! : SCRIPTS[profile.role] ?? SCRIPTS.normal!;
  const started = Date.now();
  const jobs: Job[] = [...(previous?.jobs ?? [])];
  const doors: Door[] = [...(previous?.doors ?? [])];
  const steps: Step[] = [];
  const send = (event: AgentEvent) => onEvent(structuredClone(event));

  for (const action of script.actions) {
    if (signal.aborted) break;
    if ("notice" in action) { send({ type: "notice", text: action.notice }); continue; }
    send({ type: "thinking", call: steps.length + 1, model: "gemini-3.5-flash-lite" });
    await pause(delay, signal);
    if (signal.aborted) break;
    const n = steps.length + 1;
    const input = { why: action.why, ...action.input };
    send({ type: "step_start", n, why: action.why, tool: action.tool, input });
    await pause(delay, signal);
    if (signal.aborted) break;
    const step: Step = { n, why: action.why, tool: action.tool, input, result: action.result, ms: 300 + n * 130 };
    steps.push(step);
    send({ type: "step_end", step });
    jobs.push(...JOBS.filter((job) => action.jobs?.includes(job.id)));
    if (action.door) doors.push(DOORS[action.door]!);
    send({ type: "doors", jobs, doors });
  }

  return {
    messages: [], steps, summary: signal.aborted ? "" : script.summary, endedBy: signal.aborted ? "stopped" : script.ended, problem: script.problem,
    model: "gemini-3.5-flash-lite", modelCalls: steps.length + 1, usage: { inputTokens: 1000, outputTokens: 200 },
    id: crypto.randomUUID(), kind: whatIf ? "whatif" : more ? "more" : "search", startedAt: new Date(started).toISOString(), ms: Date.now() - started,
    profile, goal: "Test goal", instructions: "Test instructions", tools: [], jobs, doors,
  };
}

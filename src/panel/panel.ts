import { startRun, type StartOptions } from "../agent/start.ts";
import { APP_NAME } from "../config.ts";
import { runToMarkdown } from "../log.ts";
import { clearAll, loadProfile, loadRuns, loadSettings, saveProfile, saveRun, saveSettings } from "../storage.ts";
import { ModelError, type AgentEvent, type Door, type EndedBy, type Job, type Profile, type Run, type Settings } from "../types.ts";
import { announce, byId } from "./dom.ts";
import { drawDoor, forgetDoors, renderDoors } from "./door-view.ts";
import { canCheckMore, clock, count, countsText, duration, logFileName, missingSkills, plainText, profileText, usedOneSite, whatIfQuestion, whatIfResult } from "./format.ts";
import { ProfileForm } from "./profile-form.ts";
import { ResumeBox } from "./resume-box.ts";
import { buildSettingsForm, fillSettings, missingKey, modelName, readSettings } from "./settings-view.ts";
import { StepList } from "./step-view.ts";

/** A search that is happening now. */
interface LiveRun { controller: AbortController; startedAt: number; jobs: Job[]; doors: Door[]; choseTab: boolean }

let settings: Settings;
/** The profile as last saved. */
let profile: Profile | null = null;
let runs: Run[] = [];
/** The finished run on screen. */
let shown: Run | null = null;
let live: LiveRun | null = null;

const scroller = byId("scroller");
const steps = new StepList();
const form = new ProfileForm((entered) => void search(entered));
const resume = new ResumeBox({ form, getSettings: () => settings, onKeyProblem: (message) => openSettings(message) });

// ---------- Screens ----------

function show(screen: "setup" | "home" | "settings"): void {
  for (const id of ["setup", "home", "settings"]) byId(id).hidden = id !== screen;
  byId("settings-open").hidden = screen === "settings";
  byId("running").hidden = !live;
  // A "what if" needs doors to recount.
  byId("whatif").hidden = live !== null || !shown?.doors.length || screen !== "home";
  byId("one-site").hidden = live !== null || !shown || !usedOneSite(shown) || Boolean(settings.tavilyKey || settings.serperKey);
  byId("more").hidden = live !== null || !shown || !canCheckMore(shown);
  byId("dock").hidden = byId("running").hidden && byId("whatif").hidden;
}

function showStart(): void {
  const firstUse = missingKey(settings) !== null && !shown && !live;
  show(firstUse ? "setup" : "home");
}

/** `problem` explains why the user was brought here. */
function openSettings(problem = ""): void {
  fillSettings(settings);
  byId("settings-status").textContent = "";
  byId("settings-message").hidden = !problem;
  byId("settings-message").textContent = problem;
  byId("clear-confirm").hidden = true;
  byId("clear").hidden = false;
  show("settings");
  scroller.scrollTop = 0;
  byId("settings-title").focus();
}

function closeSettings(): void {
  showStart();
  byId("settings-open").focus();
}

function showBrief(profile: Profile | null): void {
  byId("brief").hidden = !profile;
  byId("profile").hidden = Boolean(profile);
  if (!profile) return;
  byId("brief-role").textContent = profile.role;
  byId("brief-rest").textContent = profileText(profile);
}

function editProfile(): void {
  showBrief(null);
  scroller.scrollTop = 0;
  byId("role").focus();
}

// ---------- Layout and tabs ----------

const tabs = [byId("tab-doors"), byId("tab-steps")];
/** Wide enough for the doors and the agent steps side by side. Matches the breakpoint in panel.css. */
const wide = window.matchMedia("(min-width: 960px)");

function applyLayout(): void {
  byId("tabs").hidden = wide.matches;
  for (const id of ["doors", "steps"]) byId(id).role = wide.matches ? "region" : "tabpanel";
  // Moved, not only placed by CSS, so that the reading order matches what is seen.
  if (wide.matches) byId("side").append(byId("answer"));
  else byId("door-groups").before(byId("answer"));
  selectTab(tabs.find((tab) => tab.ariaSelected === "true")!);
}
wide.addEventListener("change", applyLayout);

function selectTab(tab: HTMLElement): void {
  for (const other of tabs) {
    const selected = other === tab;
    other.setAttribute("aria-selected", String(selected));
    other.tabIndex = selected ? 0 : -1;
    byId(other.getAttribute("aria-controls")!).hidden = !selected && !wide.matches;
  }
  if (tab.id === "tab-steps" && live) followNewest();
  else if (!wide.matches) scroller.scrollTop = Math.min(scroller.scrollTop, byId("results").offsetTop - scroller.offsetTop);
}

for (const tab of tabs) {
  tab.addEventListener("click", () => {
    if (live) live.choseTab = true;
    selectTab(tab);
  });
  tab.addEventListener("keydown", (event) => {
    const next = { ArrowRight: 1, ArrowLeft: 1, Home: -tabs.indexOf(tab), End: tabs.length - 1 - tabs.indexOf(tab) }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const target = tabs[(tabs.indexOf(tab) + next) % tabs.length]!;
    target.focus();
    target.click();
  });
}

// ---------- Keeping the newest step in view ----------

/** False once the user scrolls up to read, and true again when they return to the end. */
let following = true;
/** In the wide layout the steps have their own column, which scrolls by itself. */
const stepScroller = (): HTMLElement => (wide.matches ? byId("steps") : scroller);
for (const area of [scroller, byId("steps")]) {
  area.addEventListener("scroll", () => {
    if (area === stepScroller()) following = area.scrollHeight - area.scrollTop - area.clientHeight < 60;
  });
}

function followNewest(): void {
  following = true;
  stepScroller().scrollTop = stepScroller().scrollHeight;
}

/** Changes the list of steps, then scrolls only if the user was already at the end. */
function updateSteps(change: () => void): void {
  const follow = following && !byId("steps").hidden;
  change();
  if (follow) followNewest();
}

// ---------- Running ----------

/** Not awaited by its callers: `start` must mark the run as live at once, or a double click starts two runs. */
function remember(next: Profile): void {
  profile = next;
  saveProfile(next).catch((error: unknown) => console.warn("The profile was not saved", error));
}

async function search(entered: Profile): Promise<void> {
  if (live) return;
  remember(entered);
  const hasPasted = form.pasted.length > 0;
  // Without a web search, only a named company's own board can list office jobs.
  if (entered.filters?.workplace === "office" && !settings.tavilyKey && !settings.serperKey && !hasPasted && !/\bat\s+\S/i.test(entered.role)) {
    openSettings("On-site jobs come from the web search, which needs a free Tavily key. Add one here, or choose another workplace.");
    byId("tavilyKey").focus();
    return;
  }
  resume.reset();
  form.markUsed();
  const pasted = [...form.pasted];
  const run = await start({ profile: entered, pasted });
  // Pasted text is kept after a failure, so nobody has to find and copy it again.
  if (run && run.endedBy !== "error") form.clearPasted();
}

async function askWhatIf(): Promise<void> {
  const field = byId<HTMLInputElement>("whatif-text");
  if (live || !shown) return;
  if (!field.value.trim()) return field.focus();
  const question = whatIfQuestion(field.value);
  // The doors belong to the profile they were checked for, which may differ from the form by now.
  await start({ profile: shown.profile, whatIf: { question, previous: shown } });
}

/** Goes on with the jobs that were found but not checked, and keeps the doors that are already there. */
async function checkMore(): Promise<void> {
  if (live || !shown) return;
  await start({ profile: shown.profile, more: { previous: shown } });
}

/** "I know this" on an almost open door: adds the skills to the profile, then recounts with them. */
async function learnFrom(jobId: string): Promise<void> {
  const door = shown?.doors.find((candidate) => candidate.jobId === jobId);
  if (live || !shown || !door) return;
  const skills = missingSkills(door);
  const withSkills = (old: Profile): Profile => ({ ...old, skills: [...new Set([...old.skills, ...skills])] });
  remember(withSkills(profile ?? shown.profile));
  form.addSkills(skills);
  const names = skills.join(" and ");
  const run = await start({ profile: withSkills(shown.profile), whatIf: { question: whatIfQuestion(`learn ${names}`), previous: shown } });
  if (run?.endedBy === "finished") showOutcome("note", `${names} ${skills.length === 1 ? "is" : "are"} now in your profile. Search again to check every job with ${skills.length === 1 ? "it" : "them"}.`, "Change my search");
}

async function start(options: Pick<StartOptions, "profile" | "pasted" | "whatIf" | "more">): Promise<Run | null> {
  const missing = missingKey(settings);
  if (missing) {
    openSettings(`Add your ${missing} to start a search.`);
    return null;
  }

  const previous = (options.whatIf ?? options.more)?.previous;
  const current: LiveRun = { controller: new AbortController(), startedAt: Date.now(), jobs: previous?.jobs ?? [], doors: previous?.doors ?? [], choseTab: false };
  live = current;
  if (!previous) forgetDoors();
  steps.clear();
  hideOutcome();
  byId("answer").hidden = true;
  byId("past").hidden = true;
  byId("results").hidden = false;
  showBrief(options.profile);
  renderDoors({ ...current, running: true });
  setLogButtons(false);
  setStatus("Thinking…");
  setThinking("Thinking…");
  byId<HTMLButtonElement>("stop").disabled = false;
  show("home");
  selectTab(byId("tab-steps"));
  byId("stop").focus(); // the button that was pressed is gone, so the focus needs a useful place

  const ticker = setInterval(() => { byId("running-clock").textContent = clock(Date.now() - current.startedAt); }, 1000);
  byId("running-clock").textContent = "0:00";

  let run: Run | null = null;
  let failure: unknown;
  try {
    run = await startRun({ ...options, settings, signal: current.controller.signal, onEvent: (event) => handle(event, current) });
  } catch (error) {
    failure = error;
  }
  clearInterval(ticker);
  if (live !== current) return null; // the data was cleared during the run, so nothing may be saved
  const saved = run ? await saveRun(run) : false;
  if (live !== current) return null;

  live = null;
  setThinking("");
  byId("top-note").textContent = "";
  steps.closeUnfinished();
  const keepAtEnd = wide.matches && following;
  const hadFocus = byId("dock").contains(document.activeElement) || document.activeElement === document.body;
  if (run) {
    runs = [run, ...runs.filter((other) => other.id !== run.id)].slice(0, 20);
    showRun(run, saved ? "" : "There was no room to save this run in the browser. Save the log if you want to keep it.");
  } else {
    // A follow-up that fails must not take the results it was asked about off the screen.
    if (previous) showRun(previous);
    else {
      shown = null;
      renderDoors({ ...current, running: false });
    }
    const stopped = current.controller.signal.aborted;
    const keyProblem = failure instanceof ModelError && failure.kind === "key";
    const text = stopped ? "You stopped this search." : failure instanceof ModelError ? failure.message : "Something went wrong, and the search could not finish. Try again.";
    showOutcome(stopped ? "note" : "problem", text, keyProblem ? "Open settings" : undefined);
    if (keyProblem) openSettings(text);
    if (!stopped && !keyProblem) console.warn("The run failed", failure);
  }
  if (!current.choseTab) selectTab(byId(current.doors.length ? "tab-doors" : "tab-steps"));
  if (keepAtEnd) followNewest();
  if (byId("settings").hidden) {
    show("home");
    if (!current.choseTab) scroller.scrollTop = 0;
    if (hadFocus) (!byId("outcome").hidden ? byId("outcome") : wide.matches ? byId("doors") : byId("tab-doors")).focus({ preventScroll: true });
  } else {
    show("settings");
  }
  if (options.whatIf && run) byId<HTMLInputElement>("whatif-text").value = "";
  if (changedElsewhere) void showChanges();
  announce(`Search ended. ${byId("outcome-text").textContent} ${countsText(current.doors)}.`);
  return run;
}

function handle(event: AgentEvent, current: LiveRun): void {
  if (live !== current) return;
  switch (event.type) {
    case "thinking":
      setStatus("Thinking…");
      updateSteps(() => setThinking(`Thinking… AI call ${event.call}, ${modelName(event.model)}`));
      break;
    case "notice":
      announce(event.text);
      updateSteps(() => steps.notice(event.text));
      break;
    case "step_start":
      setStatus(event.why || `Using ${event.tool}`);
      announce(`Step ${event.n}. ${event.why}`);
      updateSteps(() => {
        setThinking("");
        steps.start(event, current.jobs);
      });
      break;
    case "step_end":
      if (!event.step.result.ok) announce(`Step ${event.step.n} didn't work. ${event.step.result.error.message}`);
      updateSteps(() => steps.end(event.step, current.jobs));
      break;
    case "doors": {
      const changed = countsText(event.doors) !== countsText(current.doors);
      current.jobs = event.jobs;
      current.doors = event.doors;
      renderDoors({ ...current, running: true });
      if (changed) announce(`${countsText(event.doors)}.`);
      break;
    }
  }
}

function setStatus(text: string): void {
  byId("running-text").textContent = text;
}

function setThinking(text: string): void {
  byId("thinking").hidden = !text;
  byId("thinking-text").textContent = text;
}

function stop(): void {
  if (!live) return;
  live.controller.abort();
  byId<HTMLButtonElement>("stop").disabled = true;
  setStatus("Stopping…");
}

// ---------- A finished run ----------

function showRun(run: Run, warning = ""): void {
  shown = run;
  const whatIf = run.kind === "whatif" ? whatIfResult(run) : undefined;
  byId("results").hidden = false;
  showBrief(run.profile);
  renderDoors({ jobs: run.jobs, doors: run.doors, running: false, whatIf });
  steps.showAll(run.steps, run.jobs);
  setLogButtons(true);
  showPastRuns();

  byId("answer").hidden = !run.summary;
  byId("answer-text").textContent = plainText(run.summary);
  byId("answer-title").textContent = !whatIf ? "In short"
    : whatIf.opens.size ? `${count(whatIf.opens.size, "more door")} would open` : "No more doors would open";

  const { text, action } = ending(run);
  const full = [text, warning].filter(Boolean).join(" ");
  if (full) showOutcome(run.endedBy === "error" || warning ? "problem" : "note", full, action);
  else hideOutcome();
}

function ending(run: Run): { text: string; action?: string } {
  const kept = run.doors.length ? ` ${count(run.doors.length, "checked job")} ${run.doors.length === 1 ? "is" : "are"} below.` : "";
  const problem = run.problem ?? "";
  const messages: Record<EndedBy, string> = {
    finished: "",
    stopped: `You stopped this search.${kept}`,
    limit: `${problem || "The agent reached its limit for one search."}${kept}`,
    error: `${problem || "The search could not finish."}${kept}`,
  };
  if (/\bsettings\b/i.test(problem)) return { text: messages[run.endedBy], action: "Open settings" };
  if (run.doors.length === 0 && run.endedBy === "finished") {
    const tip = run.profile.filters ? "Remove a filter, or try a broader role, such as “analyst”." : "Try a broader role, such as “analyst”, or another location.";
    return { text: `No matching jobs this time. ${tip}`, action: "Change my search" };
  }
  return { text: messages[run.endedBy] };
}

function showOutcome(kind: "note" | "problem", text: string, action?: string): void {
  byId("outcome").hidden = false;
  byId("outcome").className = `outcome ${kind}`;
  byId("outcome-text").textContent = text;
  byId("outcome-action").hidden = !action;
  byId("outcome-action").textContent = action ?? "";
}

function hideOutcome(): void {
  byId("outcome").hidden = true;
  byId("outcome-text").textContent = "";
}

function showPastRuns(): void {
  byId("past").hidden = runs.length < 2;
  byId("past-runs").replaceChildren(...runs.map((run) => {
    const when = new Date(run.startedAt).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
    const what = { search: run.profile.role, whatif: "What if", more: "More jobs" }[run.kind];
    return new Option(`${what}, ${when}, ${count(run.steps.length, "step")} in ${duration(run.ms)}`, run.id, false, run.id === shown?.id);
  }));
}

function setLogButtons(ready: boolean): void {
  for (const id of ["log-copy", "log-save"]) byId<HTMLButtonElement>(id).disabled = !ready;
  byId("log-status").textContent = "";
}

async function copyLog(): Promise<void> {
  if (!shown) return;
  try {
    await navigator.clipboard.writeText(runToMarkdown(shown));
    byId("log-status").textContent = "Copied";
  } catch {
    byId("log-status").textContent = "Couldn't copy. Use Save log.";
  }
}

function saveLog(): void {
  if (!shown) return;
  const url = URL.createObjectURL(new Blob([runToMarkdown(shown)], { type: "text/markdown" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = logFileName(shown);
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  byId("log-status").textContent = "Saved";
}

// ---------- Settings ----------

async function store(next: Settings, status: HTMLElement): Promise<boolean> {
  try {
    await saveSettings(next);
    settings = next;
    return true;
  } catch {
    status.textContent = "The browser could not save this. Try again.";
    return false;
  }
}

async function saveSetupKey(): Promise<void> {
  const geminiKey = byId<HTMLInputElement>("setup-key").value.trim();
  const error = byId("setup-error");
  error.textContent = geminiKey ? "" : "Paste your key first.";
  if (!geminiKey) return byId("setup-key").focus();
  if (!(await store({ ...settings, geminiKey }, error))) return;
  byId<HTMLInputElement>("setup-key").value = "";
  showStart();
  byId("resume-file").focus();
}

async function saveSettingsForm(): Promise<void> {
  const next = readSettings();
  const status = byId("settings-status");
  if (!(await store(next, status))) return;
  const missing = missingKey(next);
  status.textContent = missing ? `Saved. Add your ${missing} to use this model.` : live ? "Saved. Used from your next search." : "Saved";
  if (!missing) byId("settings-message").hidden = true;
  if (!missing && !byId("outcome").hidden && byId("outcome-action").textContent === "Open settings") hideOutcome();
}

async function clearData(): Promise<void> {
  const running = live;
  live = null; // set first, so the ending run is dropped and not saved again
  running?.controller.abort();
  try {
    await clearAll();
  } catch {
    byId("settings-status").textContent = "The browser could not delete the data. Try again.";
    return;
  }
  settings = await loadSettings();
  showNothing();
  scroller.scrollTop = 0;
  byId("setup-key").focus();
  announce("Your data was deleted.");
}

/** The first screen, as if the extension were new. */
function showNothing(): void {
  profile = null;
  runs = [];
  shown = null;
  forgetDoors();
  steps.clear();
  setThinking("");
  resume.reset();
  form.reset();
  hideOutcome();
  showBrief(null);
  byId("results").hidden = true;
  showStart();
}

function showClearConfirm(show: boolean): void {
  byId("clear-confirm").hidden = !show;
  byId("clear").hidden = show;
  byId(show ? "clear-no" : "clear").focus();
}

// ---------- The side panel and the full tab ----------
// They are separate pages. A run belongs to the page that started it, and storage is how the other one hears of it.

const isFullTab = new URLSearchParams(location.search).get("view") === "tab";
let changedElsewhere = false;

function openFullTab(): void {
  if (live) {
    byId("top-note").textContent = "A search is running here, and it can't move to a tab. Wait for it to end or stop it, then open the tab.";
    return;
  }
  void chrome.tabs.create({ url: chrome.runtime.getURL("panel.html?view=tab") });
}

/** Shows what another page saved, without disturbing a run or a form that is being filled in. */
async function showChanges(): Promise<void> {
  changedElsewhere = true;
  if (live) return; // called again when the run ends
  const [savedSettings, savedProfile, savedRuns] = await Promise.all([loadSettings(), loadProfile(), loadRuns()]);
  if (live) return;
  changedElsewhere = false;
  settings = savedSettings;
  const isNews = savedRuns[0]?.id !== runs[0]?.id;
  const wasCleared = runs.length > 0 && savedRuns.length === 0;
  runs = savedRuns;
  if (form.isBeingEdited || resume.isReading) return showPastRuns(); // the new run can still be picked from the list

  if (wasCleared) showNothing();
  if (savedProfile) {
    profile = savedProfile;
    form.fill(savedProfile);
  }
  if (isNews && runs[0]) showRun(runs[0]);
  else showPastRuns();
  if (byId("settings").hidden) showStart();
}

// ---------- Start ----------

function onSubmit(id: string, action: () => Promise<void>): void {
  byId(id).addEventListener("submit", (event) => {
    event.preventDefault();
    void action();
  });
}
function onClick(id: string, action: () => unknown): void {
  byId(id).addEventListener("click", () => void action());
}

async function open(): Promise<void> {
  document.title = APP_NAME;
  for (const node of document.querySelectorAll("[data-app-name]")) node.textContent = APP_NAME;
  byId("open-tab").hidden = isFullTab;
  byId("setup-door").append(drawDoor("open"));
  buildSettingsForm();

  onSubmit("setup-form", saveSetupKey);
  onSubmit("settings-form", saveSettingsForm);
  onSubmit("whatif", askWhatIf);
  onClick("more", checkMore);
  onClick("one-site-fix", () => {
    openSettings();
    byId("tavilyKey").focus();
  });
  onClick("setup-other", () => openSettings());
  onClick("settings-open", () => openSettings());
  onClick("settings-close", closeSettings);
  onClick("brief-edit", editProfile);
  onClick("outcome-action", () => (byId("outcome-action").textContent === "Open settings" ? openSettings() : editProfile()));
  onClick("stop", stop);
  onClick("open-tab", openFullTab);
  byId("door-groups").addEventListener("click", (event) => {
    const card = (event.target as HTMLElement).closest(".know")?.closest<HTMLElement>("[data-job]");
    if (card) void learnFrom(card.dataset.job!);
  });
  onClick("log-copy", copyLog);
  onClick("log-save", saveLog);
  onClick("clear", () => showClearConfirm(true));
  onClick("clear-no", () => showClearConfirm(false));
  onClick("clear-yes", clearData);
  byId<HTMLSelectElement>("past-runs").addEventListener("change", (event) => {
    const run = runs.find((candidate) => candidate.id === (event.target as HTMLSelectElement).value);
    if (run) showRun(run);
  });

  const [savedSettings, savedProfile, savedRuns] = await Promise.all([loadSettings(), loadProfile(), loadRuns()]);
  settings = savedSettings;
  profile = savedProfile;
  runs = savedRuns;
  if (profile) form.fill(profile);
  if (runs[0]) showRun(runs[0]);
  applyLayout();
  showStart();
  chrome.storage.onChanged.addListener(() => void showChanges());
}

void open();

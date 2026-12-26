import type { Blocker, Door, Job, Verdict } from "../types.ts";
import { BLOCKER_TEXT, count, countDoors, dateText, missingSkills, safeLink, TRUST_TEXT } from "./format.ts";
import { byId, el, outsideLink, syncChildren } from "./dom.ts";

export interface DoorsState {
  jobs: Job[];
  doors: Door[];
  running: boolean;
  /** Closed doors that the latest "what if" would open. */
  whatIf?: { skills: string[]; opens: Set<string> };
}

/** How a door is shown. An "almost" door is still closed, and is counted as closed. */
type Look = Verdict | "would-open" | "almost";
const HEADINGS: Record<Look, string> = {
  "would-open": "Would open",
  open: "Open to you",
  almost: "Almost open",
  closed: "Closed for now",
  unsure: "Not sure",
};
const WORDS: Record<Verdict, string> = { open: "Open", closed: "Closed", unsure: "Unsure" };

/** The drawn door. It is decoration: the verdict is always written next to it. */
export function drawDoor(look: Look | "waiting"): HTMLElement {
  const door = el("span", `door ${look === "almost" ? "closed almost" : look}`, el("span", "door-light"), el("span", "door-leaf", el("span", "door-knob")));
  door.ariaHidden = "true";
  return door;
}

// Built cards are kept, so a door swings once, when its verdict arrives, and not on every update.
let cards = new Map<string, { key: string; card: HTMLElement; small: HTMLElement }>();
const waiting = drawDoor("waiting");

export function forgetDoors(): void {
  cards = new Map();
}

export function renderDoors({ jobs, doors, running, whatIf }: DoorsState): void {
  const jobsById = new Map(jobs.map((job) => [job.id, job]));
  const groups: Record<Look, HTMLElement[]> = { "would-open": [], open: [], almost: [], closed: [], unsure: [] };
  byId("results").classList.toggle("is-running", running);
  const hallway: HTMLElement[] = [];

  for (const door of doors) {
    const job = jobsById.get(door.jobId);
    if (!job) continue;
    const away = missingSkills(door).length;
    const look: Look = whatIf?.opens.has(door.jobId) ? "would-open" : away ? "almost" : door.verdict;
    const key = JSON.stringify([look, door, job, look === "would-open" && whatIf?.skills]);
    let built = cards.get(door.jobId);
    if (built?.key !== key) {
      built = { key, card: doorCard(job, door, look, whatIf?.skills ?? []), small: drawDoor(look) };
      // Doors swing when they are news, not when an earlier run is shown again.
      if (running || look === "would-open") for (const node of [built.card, built.small]) node.classList.add("fresh");
      cards.set(door.jobId, built);
    }
    groups[look].push(built.card);
    hallway.push(built.small);
  }

  const away = (card: HTMLElement) => Number(card.dataset.away);
  groups.almost.sort((a, b) => away(a) - away(b));
  syncChildren(byId("hallway"), running ? [...hallway, waiting] : hallway);
  renderCounts(jobs, doors, running);
  syncChildren(byId("door-groups"), (Object.keys(groups) as Look[])
    .filter((look) => groups[look].length > 0)
    .map((look) => doorGroup(look, groups[look])));
  if (doors.length === 0) byId("door-groups").replaceChildren(running ? el("p", "nothing-yet", "Doors appear here as soon as the agent has checked a posting.") : "");
}

function renderCounts(jobs: Job[], doors: Door[], running: boolean): void {
  const counts = countDoors(doors);
  for (const verdict of ["open", "closed", "unsure"] as const) byId(`count-${verdict}`).textContent = String(counts[verdict]);
  byId("checked").textContent = jobs.length > doors.length
    ? `${count(doors.length, "job")} checked${running ? " so far" : ""}, ${jobs.length} found`
    : `${count(doors.length, "job")} checked`;
}

function doorGroup(look: Look, items: HTMLElement[]): HTMLElement {
  const id = `group-${look}`;
  let group = document.getElementById(id);
  if (!group) {
    const heading = el("h2", "", HEADINGS[look]);
    heading.id = `${id}-title`;
    group = el("section", `door-group ${look}`, heading, el("ul"));
    group.id = id;
    group.setAttribute("aria-labelledby", heading.id);
  }
  syncChildren(group.querySelector("ul")!, items);
  return group;
}

function doorCard(job: Job, door: Door, look: Look, skills: string[]): HTMLElement {
  const place = [job.company, job.location].filter(Boolean).join(", ");
  const missing = missingSkills(door);
  const word = look === "would-open" ? `Closed today, would open with ${skills.join(" and ")}`
    : look === "almost" ? `Closed, ${count(missing.length, "skill")} away: ${missing.join(", ")}`
    : WORDS[door.verdict];
  const card = el("li", `card ${look === "almost" ? "closed almost" : look}`,
    drawDoor(look),
    el("div", "card-head", el("p", "verdict", word), el("h3", "", job.title || "Untitled job"), place && el("p", "place", place)),
    el("div", "card-proof",
      door.quote && quoteLine(door.quote),
      ...door.blockers.map(requirement),
      door.verdict !== "closed" && door.why && el("p", "reason", door.why),
      metList(door)),
    cardFoot(job, look === "almost" && knowButton(missing)));
  card.dataset.job = job.id;
  card.dataset.away = String(missing.length);
  return card;
}

/** Handled in panel.ts, which finds the skills through the card's job. Hidden while a run is active. */
function knowButton(skills: string[]): HTMLElement {
  const label = skills.length === 1 ? "I know this" : "I know these";
  const button = el("button", "know secondary small", label);
  button.type = "button";
  button.setAttribute("aria-label", `${label}: ${skills.join(", ")}`);
  return button;
}

function requirement({ type, needs, quote }: Blocker): HTMLElement {
  return el("div", "requirement", el("p", "need", el("span", "", `${BLOCKER_TEXT[type] ?? "Other"}: `), needs), quoteLine(quote));
}

/** The must-haves the user already meets, folded away so the main line stays the hero. */
function metList(door: Door): HTMLElement | null {
  const met = door.met ?? [];
  if (met.length === 0) return null;
  const total = met.length + door.blockers.length;
  return el("details", "met",
    el("summary", "", door.verdict === "unsure" ? `Meets ${count(met.length, "must-have")}` : `Meets ${met.length} of ${count(total, "must-have")}`),
    ...met.map(requirement));
}

function quoteLine(quote: string): HTMLElement {
  return el("blockquote", "quote", el("span", "", `“${quote}”`));
}

function cardFoot(job: Job, extra: HTMLElement | false): HTMLElement {
  const facts = [job.source === "pasted" ? "Pasted by you" : TRUST_TEXT[job.trust], dateText(job.date), job.pay].filter(Boolean).join(" · ");
  const url = job.source === "pasted" ? null : safeLink(job.url);
  let open: HTMLElement | null = null;
  if (url) {
    open = outsideLink(url, "open-job", "Open job");
    open.setAttribute("aria-label", `Open job: ${job.title}, in a new tab`);
  }
  // Himalayas asks for a visible link back wherever its jobs are shown.
  // The other websites are named, so it is clear where a job was found.
  const credit = job.source === "himalayas" ? outsideLink("https://himalayas.app/", "credit", "via Himalayas") : url && el("span", "credit", `via ${new URL(url).hostname.replace(/^www\./, "")}`);
  return el("div", "card-foot", el("p", "facts", facts), (open || credit || extra) && el("div", "card-links", open, extra, credit));
}

import type { AgentEvent, Job, Step } from "../types.ts";
import { duration, inputFacts, resultText } from "./format.ts";
import { byId, el } from "./dom.ts";

type StepStart = Extract<AgentEvent, { type: "step_start" }>;

/** The list of steps. A card is added when a step starts and filled in when it ends. */
export class StepList {
  private readonly list = byId("step-list");
  private readonly cards = new Map<number, HTMLElement>();
  private lastFailed = false;

  clear(): void {
    this.list.replaceChildren();
    this.cards.clear();
    this.lastFailed = false;
  }

  showAll(steps: Step[], jobs: Job[]): void {
    this.clear();
    for (const step of steps) {
      this.start(step, jobs);
      this.end(step, jobs);
    }
  }

  start(step: Omit<StepStart, "type">, jobs: Job[]): void {
    const facts = inputFacts(step.input, jobs);
    const card = el("li", "step running",
      el("p", "step-number", el("span", "hidden-text", "Step "), String(step.n)),
      el("div", "step-body",
        step.why && el("p", "step-why", el("span", "step-label", "💭 Why this step"), step.why),
        el("p", "step-tool", el("code", "", step.tool)),
        facts.length > 0 && el("dl", "step-input", ...facts.map((fact) => el("div", "", el("dt", "", fact.label), el("dd", "", fact.value)))),
        el("p", "step-result", "Working…")));
    this.cards.set(step.n, card);
    this.list.append(card);
  }

  end(step: Step, jobs: Job[]): void {
    if (!this.cards.has(step.n)) this.start(step, jobs);
    const card = this.cards.get(step.n)!;
    const failed = !step.result.ok;
    const recovered = !failed && this.lastFailed;
    this.lastFailed = failed;

    card.className = `step ${failed ? "failed" : recovered ? "recovered" : "done"}`;
    const tag = failed ? "Didn't work" : recovered ? "Back on track" : "";
    card.querySelector(".step-result")!.replaceWith(
      el("div", "step-outcome",
        tag && el("strong", "step-tag", tag),
        el("p", "step-result", resultText(step, jobs)),
        !step.result.ok && el("p", "step-hint", "What to try next: ", step.result.error.hint)),
      details(step));
  }

  /** Steps that never finished, for example because the user pressed Stop. */
  closeUnfinished(): void {
    for (const line of this.list.querySelectorAll(".step.running .step-result")) line.textContent = "Stopped before it finished";
    for (const card of this.list.querySelectorAll(".step.running")) card.className = "step cut";
  }

  notice(text: string): void {
    this.list.append(el("li", "step-notice", text));
  }
}

function details(step: Step): HTMLElement {
  const box = el("details", "step-details", el("summary", "", "Full input and result", el("span", "step-time", duration(step.ms))));
  // The JSON can be long, so it is written only when someone opens it.
  box.addEventListener("toggle", () => {
    if (!box.open || box.querySelector("pre")) return;
    for (const [title, value] of [["Input", step.input], ["Result", step.result]] as const) {
      const json = el("pre", "", JSON.stringify(value, null, 2));
      json.tabIndex = 0; // lets keyboard users scroll it
      json.setAttribute("role", "region");
      json.setAttribute("aria-label", `${title} of step ${step.n}`);
      box.append(el("p", "step-label", title), json);
    }
  });
  return box;
}

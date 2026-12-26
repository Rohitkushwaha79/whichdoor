import { FILTER_CHOICES, readFilters } from "../jobs/filters.ts";
import type { ResumeProfile } from "../resume/to-profile.ts";
import type { Filters, Profile } from "../types.ts";
import { countryName, splitSkills } from "./format.ts";
import { byId, el } from "./dom.ts";

const COUNTRIES = ("AE AR AT AU BD BE BG BR CA CH CL CN CO CR CY CZ DE DK EE EG ES FI FR GB GE GH GR HK HR HU ID IE IL IN IS IT JP KE KR LK LT LU LV "
  + "MA MT MX MY NG NL NO NP NZ PE PH PK PL PT QA RO RS SA SE SG SI SK TH TN TR TW UA UG US UY VN ZA").split(" ");
const MIN_POSTING = 80;
const EXAMPLE: Profile = { skills: ["Python", "Excel"], years: 0, role: "Data analyst", country: "IN", place: "remote", education: "BSc Statistics", languages: "English, Hindi" };

const FIELDS = ["role", "skills", "years", "country", "place", "education", "languages"] as const;
type Field = (typeof FIELDS)[number];

const FILTERS = Object.keys(FILTER_CHOICES) as (keyof Filters)[];
const ANY: Record<keyof Filters, string> = { posted: "Any time", workplace: "Any", type: "Any", level: "Any" };
const filterSelect = (name: keyof Filters) => byId<HTMLSelectElement>(`filter-${name}`);
const input = (id: string) => byId<HTMLInputElement>(id);

export class ProfileForm {
  /** Postings waiting for the next search. */
  pasted: string[] = [];
  /** What each field held before the resume filled it. A field leaves this list once the user edits it. */
  private beforeResume = new Map<Field, string>();
  /** Something was entered that no search has used yet. */
  private changed = false;

  constructor(onSubmit: (profile: Profile) => void) {
    const options = COUNTRIES.map((code) => ({ code, name: countryName(code) })).sort((a, b) => a.name.localeCompare(b.name));
    byId("country").append(...options.map(({ code, name }) => new Option(name, code, code === "IN", code === "IN")));

    for (const name of FILTERS) {
      filterSelect(name).append(new Option(ANY[name], ""), ...Object.entries(FILTER_CHOICES[name]).map(([value, text]) => new Option(text, value)));
    }

    byId("profile").addEventListener("submit", (event) => {
      event.preventDefault();
      const profile = this.read();
      if (profile) onSubmit(profile);
    });
    byId("profile").addEventListener("input", (event) => {
      this.changed = true;
      this.unmark((event.target as HTMLElement).id as Field);
    });
    byId("example").addEventListener("click", () => {
      const filters = this.readFilters();
      this.fill({ ...EXAMPLE, ...(filters && { filters }) }); // an example person, but still the user's own filters
      this.changed = true;
    });
    byId("paste-toggle").addEventListener("click", () => this.showPaste(Boolean(byId("paste").hidden)));
    byId("paste-add").addEventListener("click", () => this.addPasted());
  }

  /** Whether replacing the form now would take work away from the user. */
  get isBeingEdited(): boolean {
    const page = byId("profile");
    return page.checkVisibility() && (this.changed || this.pasted.length > 0 || page.contains(document.activeElement));
  }

  /** The profile is in use now, so nothing in the form is waiting. */
  markUsed(): void {
    this.changed = false;
    this.clearMarks();
  }

  addSkills(skills: string[]): void {
    input("skills").value = splitSkills([input("skills").value, ...skills].join(",")).join(", ");
  }

  fill(profile: Profile): void {
    input("role").value = profile.role;
    input("skills").value = profile.skills.join(", ");
    input("years").value = String(profile.years);
    this.chooseCountry(profile.country);
    input("place").value = profile.place ?? "";
    input("education").value = profile.education ?? "";
    input("languages").value = profile.languages ?? "";
    for (const name of FILTERS) filterSelect(name).value = profile.filters?.[name] ?? "";
    this.markUsed();
    this.showErrors({});
  }

  /** Fills in what the resume says, and leaves a field alone when the resume says nothing about it. */
  fillFromResume(found: ResumeProfile): { canUndo: boolean; missing: string[] } {
    const country = found.country?.trim().toUpperCase() ?? "";
    const values: Record<Field, string> = {
      role: found.role?.trim() ?? "",
      skills: found.skills.join(", "),
      years: found.years !== undefined && Number.isFinite(found.years) ? String(found.years) : "",
      country: /^[A-Z]{2}$/.test(country) ? country : "",
      place: found.place?.trim() ?? "",
      education: found.education?.trim() ?? "",
      languages: found.languages?.trim() ?? "",
    };
    const filled = FIELDS.filter((id) => values[id] !== "");
    const canUndo = FIELDS.some((id) => id !== "country" && input(id).value.trim() !== "");
    this.clearMarks();
    this.changed = true;
    for (const id of filled) {
      this.beforeResume.set(id, input(id).value);
      if (id === "country") this.chooseCountry(values.country);
      else input(id).value = values[id];
      this.mark(id);
    }
    this.showErrors({});
    const needed = { role: "your dream role", skills: "your skills", years: "your years of experience" };
    return { canUndo, missing: (Object.keys(needed) as (keyof typeof needed)[]).filter((id) => !input(id).value.trim()).map((id) => needed[id]) };
  }

  /** Puts back what the resume replaced, but keeps anything the user has typed since. */
  undoResume(): void {
    for (const [id, value] of this.beforeResume) input(id).value = value;
    this.clearMarks();
  }

  private clearMarks(): void {
    for (const id of [...this.beforeResume.keys()]) this.unmark(id);
  }

  private mark(id: Field): void {
    input(id).classList.add("from-resume");
    input(id).setAttribute("aria-describedby", `from-resume ${input(id).getAttribute("aria-describedby") ?? ""}`.trim());
  }

  private unmark(id: Field): void {
    if (!this.beforeResume.delete(id)) return;
    input(id).classList.remove("from-resume");
    const rest = (input(id).getAttribute("aria-describedby") ?? "").replace(/^from-resume\s*/, "");
    if (rest) input(id).setAttribute("aria-describedby", rest);
    else input(id).removeAttribute("aria-describedby");
  }

  private chooseCountry(code: string): void {
    const select = byId<HTMLSelectElement>("country");
    if (![...select.options].some((option) => option.value === code)) select.append(new Option(countryName(code), code));
    select.value = code;
  }

  reset(): void {
    byId<HTMLFormElement>("profile").reset();
    this.markUsed();
    this.clearPasted();
    this.showPaste(false);
    this.showErrors({});
  }

  clearPasted(): void {
    this.pasted = [];
    this.renderPasted();
  }

  /** The profile, or null after showing what is missing. */
  private read(): Profile | null {
    const role = input("role").value.trim();
    const skills = splitSkills(input("skills").value);
    const years = input("years").valueAsNumber;
    const valid = this.showErrors({
      role: role ? "" : "Enter the job you want, such as Data analyst.",
      skills: skills.length ? "" : "Enter at least one skill.",
      years: years >= 0 && years <= 50 ? "" : "Enter a number from 0 to 50. 0 is fine.",
    });
    if (!valid) return null;
    const place = input("place").value.trim();
    const education = input("education").value.trim();
    const languages = input("languages").value.trim();
    const filters = this.readFilters();
    return {
      role, skills, years, country: byId<HTMLSelectElement>("country").value,
      ...(place && { place }), ...(education && { education }), ...(languages && { languages }), ...(filters && { filters }),
    };
  }

  private readFilters(): Filters | undefined {
    return readFilters(Object.fromEntries(FILTERS.map((name) => [name, filterSelect(name).value])));
  }

  private showErrors(errors: { role?: string; skills?: string; years?: string }): boolean {
    let first: HTMLInputElement | undefined;
    for (const id of ["role", "skills", "years"] as const) {
      const message = errors[id] ?? "";
      byId(`${id}-error`).textContent = message;
      input(id).setAttribute("aria-invalid", String(Boolean(message)));
      if (message) first ??= input(id);
    }
    first?.focus();
    return !first;
  }

  private showPaste(show: boolean): void {
    byId("paste").hidden = !show;
    byId("paste-toggle").setAttribute("aria-expanded", String(show));
    if (show) byId("paste-text").focus();
  }

  private addPasted(): void {
    const box = byId<HTMLTextAreaElement>("paste-text");
    const text = box.value.trim();
    const problem = text.length < MIN_POSTING ? "That looks too short to be a job posting. Paste the whole text."
      : this.pasted.includes(text) ? "You've already added this posting." : "";
    byId("paste-error").textContent = problem;
    box.focus();
    if (problem) return;
    this.pasted.push(text);
    box.value = "";
    this.renderPasted();
  }

  private renderPasted(): void {
    byId("pasted").replaceChildren(...this.pasted.map((text, i) => {
      const firstLine = text.split("\n", 1)[0]!.slice(0, 80);
      const remove = el("button", "link", "Remove");
      remove.type = "button";
      remove.setAttribute("aria-label", `Remove pasted job: ${firstLine}`);
      remove.addEventListener("click", () => {
        this.pasted.splice(i, 1);
        this.renderPasted();
        byId("paste-toggle").focus();
      });
      return el("li", "", el("span", "", firstLine), remove);
    }));
  }
}

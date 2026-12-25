import { readResume, ResumeError } from "../resume/read-file.ts";
import { resumeToProfile, type ResumeProfile } from "../resume/to-profile.ts";
import { ModelError, type Settings } from "../types.ts";
import { announce, byId } from "./dom.ts";
import { drawDoor } from "./door-view.ts";
import type { ProfileForm } from "./profile-form.ts";

const PICK_LABEL = { idle: "Fill from my resume", working: "", done: "Use another resume", error: "Try again" };
type State = keyof typeof PICK_LABEL;

interface Options {
  form: ProfileForm;
  getSettings(): Settings;
  /** The AI service refused the key, or there is none. */
  onKeyProblem(message: string): void;
}

/** Fills the profile form from a resume. It never starts a search, and never stores the file or its text. */
export class ResumeBox {
  private readonly box = byId("resume");
  private readonly file = byId<HTMLInputElement>("resume-file");
  private readonly options: Options;
  /** The resume being read now. A result that arrives after this has changed is ignored. */
  private current: AbortController | null = null;

  constructor(options: Options) {
    this.options = options;
    byId("resume-door").append(drawDoor("open"));
    this.file.addEventListener("change", () => {
      const files = [...(this.file.files ?? [])];
      this.file.value = ""; // so that choosing the same file again still counts as a change
      void this.take(files);
    });
    byId("resume-cancel").addEventListener("click", () => {
      this.reset();
      this.file.focus();
      announce("Cancelled. Nothing was changed.");
    });
    byId("resume-undo").addEventListener("click", () => {
      options.form.undoResume();
      this.reset();
      this.file.focus();
      announce("Your earlier answers are back.");
    });
    byId("example").addEventListener("click", () => this.reset());
    this.acceptDrops();
  }

  get isReading(): boolean {
    return this.current !== null;
  }

  /** Stops any reading and returns to the first state. */
  reset(): void {
    this.current?.abort();
    this.current = null;
    this.show("idle");
  }

  private acceptDrops(): void {
    // Without this, a file dropped beside the box would replace the whole panel with that file.
    for (const type of ["dragover", "drop"]) document.addEventListener(type, (event) => event.preventDefault());
    this.box.addEventListener("dragover", () => this.box.classList.add("dragging"));
    this.box.addEventListener("dragleave", (event) => {
      if (!this.box.contains(event.relatedTarget as Node | null)) this.box.classList.remove("dragging");
    });
    this.box.addEventListener("drop", (event) => {
      this.box.classList.remove("dragging");
      const files = [...(event.dataTransfer?.files ?? [])];
      if (files.length && !this.current) void this.take(files);
    });
  }

  private async take(files: File[]): Promise<void> {
    const [file] = files;
    if (!file) return;
    if (files.length > 1) return this.fail("Add one file at a time.");

    this.current?.abort();
    const controller = new AbortController();
    this.current = controller;
    this.show("working", "Reading your resume…");
    byId("resume-cancel").focus(); // the file button is gone while this runs
    announce("Reading your resume.");
    try {
      const text = await readResume(file);
      if (this.current !== controller) return;
      this.show("working", "Finding your skills…");
      const found = await resumeToProfile({
        text,
        settings: this.options.getSettings(),
        signal: controller.signal,
        onNotice: (notice) => { if (this.current === controller) this.show("working", notice); },
      });
      if (this.current === controller) this.finish(found);
    } catch (error) {
      if (this.current !== controller) return;
      const known = error instanceof ResumeError || error instanceof ModelError;
      if (!known) console.warn("The resume could not be read", error);
      this.fail(known ? error.message : "Something went wrong while reading your resume. Try again, or type your details below.");
      if (error instanceof ModelError && error.kind === "key") this.options.onKeyProblem(error.message);
    }
  }

  private finish(found: ResumeProfile): void {
    const { canUndo, missing } = this.options.form.fillFromResume(found);
    const hadFocus = this.hasFocus();
    this.current = null;
    const text = "Filled from your resume. Check it before you search.";
    const note = [found.note, missing.length && `Still to add: ${missing.join(" and ")}.`].filter(Boolean).join(" ");
    this.show("done", text, note);
    byId("resume-undo").hidden = !canUndo;
    if (hadFocus) byId("role").focus({ preventScroll: true });
    announce(`${text} ${note}`);
  }

  private fail(message: string): void {
    const hadFocus = this.hasFocus();
    this.current = null;
    this.show("error", message);
    if (hadFocus) this.file.focus();
    announce(message);
  }

  private hasFocus(): boolean {
    return this.box.contains(document.activeElement) || document.activeElement === document.body;
  }

  private show(state: State, message = "", note = ""): void {
    this.box.dataset.state = state;
    byId("resume-message").textContent = message;
    byId("resume-note").textContent = note;
    byId("resume-cancel").hidden = state !== "working";
    byId("resume-undo").hidden = true;
    byId("resume-pick").hidden = state === "working";
    byId("resume-label").textContent = PICK_LABEL[state];
  }
}

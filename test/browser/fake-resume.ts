// Stands in for src/resume/* in the browser test. The text of the file picks what happens.
import type { ResumeProfile } from "../../src/resume/to-profile.ts";
import { ModelError, type Settings } from "../../src/types.ts";

export class ResumeError extends Error {}

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

export async function readResume(file: File): Promise<string> {
  const text = await file.text();
  await pause(150);
  if (/\.png$/.test(file.name)) throw new ResumeError("WhichDoor can read PDF, Word (.docx) and text files.");
  if (text.includes("locked")) throw new ResumeError("This PDF is locked with a password. Save a copy without one and try again.");
  return text;
}

export async function resumeToProfile({ text, onNotice }: { text: string; settings: Settings; signal: AbortSignal; onNotice(text: string): void }): Promise<ResumeProfile> {
  await pause(150);
  if (text.includes("slow")) {
    onNotice("Gemini is busy. Trying the backup model.");
    // Answers only when the test says so, even after Cancel, to prove that a late answer is ignored.
    await new Promise<void>((done) => { (window as unknown as { answerLate(): void }).answerLate = done; });
  }
  if (text.includes("rejected")) throw new ModelError("key", "Gemini didn't accept this key. Check it in Settings.");
  if (text.includes("partial")) return { role: "", skills: ["Figma"], place: "" };
  return {
    role: "Computer vision engineer", years: 2, education: "BSc Mathematics", languages: "English, Hindi", place: "Bengaluru", country: "IN",
    skills: ["Python", "PyTorch", "TensorFlow", "OpenCV", "YOLO", "Object detection", "Image segmentation", "NumPy", "SQL", "Docker", "AWS", "Git"],
    note: "Counted 2 years from your job dates. Internships are not included.",
  };
}

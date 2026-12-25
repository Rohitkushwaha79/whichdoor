import assert from "node:assert/strict";
import { test } from "node:test";
import { deflateRawSync } from "node:zlib";
import { readResume } from "../../src/resume/read-file.ts";
import { countYears, removePersonalDetails, toProfile } from "../../src/resume/to-profile.ts";

const RESUME = `Asha Verma
asha.verma@example.com | +91 98765 43210 | linkedin.com/in/ashaverma | github.com/ashaverma
Pune, India

Computer Vision Engineer, Acme Robotics    Jan 2024 - Present
Built defect detection with Python, PyTorch and OpenCV. Asha Verma led the C++ port.
Intern, Blue Labs    Jun 2023 - Aug 2023

Education: B.Sc. Mathematics, Pune University, 2023
Languages: English, Hindi and Marathi`;
const today = new Date(2026, 11, 25);

test("the name, contact details and links never reach the AI, but the rest does", () => {
  const safe = removePersonalDetails(RESUME);
  for (const secret of ["Asha", "Verma", "ashaverma", "example.com", "98765"]) assert.ok(!safe.toLowerCase().includes(secret.toLowerCase()), secret);
  for (const kept of ["Computer Vision Engineer", "C++", "B.Sc. Mathematics", "Jan 2024 - Present", "Pune"]) assert.ok(safe.includes(kept), kept);
});

test("a heading on the first line is not mistaken for a name", () => {
  assert.match(removePersonalDetails("Data Analyst\nI am a Data Analyst."), /I am a Data Analyst/);
  assert.match(removePersonalDetails("Curriculum Vitae\nText"), /Curriculum Vitae/);
});

test("only what the resume says is kept", () => {
  const profile = toProfile({
    role: "Computer Vision Engineer", skills: ["Python", "python", "PyTorch", "C++", "Kubernetes", "Open", "Java"],
    jobs: [], education: "B.Sc. Mathematics (completed)", languages: ["English", "French"], city: "Pune", country: "in",
  }, RESUME, today);
  assert.deepEqual(profile.skills, ["python", "PyTorch", "C++"]);
  assert.equal(profile.role, "Computer Vision Engineer");
  assert.equal(profile.education, "B.Sc. Mathematics (completed)");
  assert.equal(profile.languages, "English");
  assert.deepEqual([profile.place, profile.country], ["Pune", "IN"]);
  assert.equal(toProfile({ skills: ["Python"], education: "PhD Physics" }, RESUME, today).education, undefined);
  assert.throws(() => toProfile({ skills: ["Cobol"] }, RESUME, today), /no skills/);
});

test("code adds up the years", () => {
  const job = (start: string, end: string, kind = "job") => ({ title: "x", kind, start, end });
  // January 2024 to November 2026 is 35 months, and the running month is not counted.
  assert.equal(countYears([job("2024-01", "present")], today).years, 2.5);
  assert.equal(countYears([job("2023-01", "2024-12"), job("2024-01", "2024-12")], today).years, 2, "jobs at the same time count once");
  assert.equal(countYears([job("2022", "2023")], today).years, 2, "years without months");
  const intern = countYears([job("2023-06", "2023-08", "internship")], today);
  assert.equal(intern.years, 0);
  assert.match(intern.note!, /Internships \(3 months\) are not counted/);
  assert.deepEqual(countYears([job("soon", "2024-01"), job("2024-05", "2023-01")], today), {}, "unreadable dates are left out");
  assert.deepEqual(countYears("nonsense", today), {});
});

test("reads a Word file, including special characters", async () => {
  const lines = RESUME.replaceAll("&", "&amp;").split("\n").map((line) => `<w:p><w:r><w:t>${line}</w:t></w:r></w:p>`).join("");
  const xml = `<w:document><w:body>${lines}<w:p><w:r><w:t>R&amp;D &lt;tools&gt; caf&#233;</w:t></w:r></w:p></w:body></w:document>`;
  const text = await readResume(new File([zip({ "[Content_Types].xml": "<x/>", "word/document.xml": xml })], "resume.docx"));
  assert.match(text, /^Asha Verma\n/);
  assert.match(text, /R&D <tools> café$/);
});

test("reads a PDF", async () => {
  const text = await readResume(new File([pdf(RESUME.split("\n"))], "resume.pdf"));
  assert.match(text, /Computer Vision Engineer, Acme Robotics/);
  assert.match(text, /B\.Sc\. Mathematics, Pune University/);
});

test("explains files it can't read", async () => {
  const reject = (parts: BlobPart[], name: string, message: RegExp) => assert.rejects(readResume(new File(parts, name)), message);
  await reject(["x".repeat(5_000_001)], "big.txt", /larger than 5 MB/);
  await reject(["\u00d0\u00cf old word file"], "resume.doc", /PDF, Word \(\.docx\) and text/);
  await reject([zip({ "other.xml": "<x/>" })], "resume.docx", /Word file could not be read/);
  await reject([pdf(["Scan"])], "scan.pdf", /hardly any text/);
  await reject(["%PDF-1.7 broken"], "broken.pdf", /PDF could not be read/);
});

/** The smallest zip archive that a reader accepts. */
function zip(files: Record<string, string>): Uint8Array<ArrayBuffer> {
  const bodies: Buffer[] = [];
  const list: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const packed = deflateRawSync(content);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt32LE(packed.length, 20);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42);
    bodies.push(local, Buffer.from(name), packed);
    list.push(entry, Buffer.from(name));
    offset += 30 + name.length + packed.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...bodies, ...list, end]));
}

function pdf(lines: string[]): Uint8Array<ArrayBuffer> {
  const content = `BT /F1 10 Tf 40 780 Td 14 TL ${lines.map((line) => `(${line.replace(/[()\\]/g, "\\$&")}) Tj T*`).join(" ")} ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let file = "%PDF-1.4\n";
  const offsets = objects.map((object, i) => {
    const at = file.length;
    file += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return at;
  });
  const start = file.length;
  file += `xref\n0 6\n0000000000 65535 f \n${offsets.map((at) => `${String(at).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${start}\n%%EOF`;
  return new Uint8Array(Buffer.from(file, "latin1"));
}

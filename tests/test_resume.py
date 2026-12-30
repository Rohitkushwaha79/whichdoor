"""Tests for reading a resume. The files are built here and a pretend AI answers, so no key or network is needed."""

import io
import zipfile
from datetime import date

import pytest
from pypdf import PdfReader, PdfWriter

import resume
from resume import ResumeError, read_resume, resume_to_profile

RESUME = """Asha Verma
asha.verma@example.com | +91 98765 43210 | linkedin.com/in/ashaverma | github.com/ashaverma
Pune, India

Computer Vision Engineer, Acme Robotics    Jan 2024 - Present
Built defect detection with Python, PyTorch and OpenCV. Asha Verma led the C++ port.
Intern, Blue Labs    Jun 2023 - Aug 2023

Education: B.Sc. Mathematics, Pune University, 2023
Languages: English, Hindi and Marathi"""
TODAY = date(2026, 12, 25)


class PretendModel:
    """Replies with the next prepared steps, and remembers what it was sent."""

    def __init__(self, *replies: list[dict]):
        self.replies = list(replies)
        self.seen: list[tuple] = []

    async def ask(self, instructions, history, tools):
        self.seen.append((instructions, list(history), tools))
        return self.replies.pop(0)


def saves(**arguments) -> list[dict]:
    return [{"type": "function_call", "id": "c1", "name": "save_profile", "arguments": arguments}]


def says(text: str) -> list[dict]:
    return [{"type": "model_output", "content": [{"type": "text", "text": text}]}]


def zip_file(files: dict[str, str]) -> bytes:
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, content in files.items():
            archive.writestr(name, content)
    return out.getvalue()


def docx(body: str) -> bytes:
    xml = f"<w:document><w:body>{body}</w:body></w:document>"
    return zip_file({"[Content_Types].xml": "<x/>", "word/document.xml": xml})


def paragraph(text: str) -> str:
    return f"<w:p><w:r><w:t>{text}</w:t></w:r></w:p>"


def pdf(*pages: list[str]) -> bytes:
    """The smallest PDF that a reader accepts, with the given lines of text on each page."""
    kids = " ".join(f"{4 + 2 * i} 0 R" for i in range(len(pages)))
    objects = [
        "<< /Type /Catalog /Pages 2 0 R >>",
        f"<< /Type /Pages /Kids [{kids}] /Count {len(pages)} >>",
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    for i, lines in enumerate(pages):
        escaped = [line.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)") for line in lines]
        content = f"BT /F1 10 Tf 40 780 Td 14 TL {' '.join(f'({line}) Tj T*' for line in escaped)} ET"
        objects.append(f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents {5 + 2 * i} 0 R "
                       "/Resources << /Font << /F1 3 0 R >> >> >>")
        objects.append(f"<< /Length {len(content)} >>\nstream\n{content}\nendstream")

    file, offsets = "%PDF-1.4\n", []
    for number, body in enumerate(objects, 1):
        offsets.append(len(file))
        file += f"{number} 0 obj\n{body}\nendobj\n"
    start = len(file)
    table = "".join(f"{at:010} 00000 n \n" for at in offsets)
    file += f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n{table}"
    file += f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{start}\n%%EOF"
    return file.encode("latin-1")


def locked_pdf(password: str) -> bytes:
    writer = PdfWriter()
    writer.append(PdfReader(io.BytesIO(pdf(RESUME.split("\n")))))
    writer.encrypt(user_password=password, owner_password="owner", algorithm="RC4-128")
    out = io.BytesIO()
    writer.write(out)
    return out.getvalue()


def rejects(data: bytes, filename: str, message: str) -> None:
    with pytest.raises(ResumeError, match=message):
        read_resume(data, filename)


# Reading files


def test_reads_a_word_file_including_special_characters():
    body = "".join(paragraph(line.replace("&", "&amp;")) for line in RESUME.split("\n"))
    text = read_resume(docx(body + paragraph("R&amp;D &lt;tools&gt; caf&#233; &#x2713;")), "resume.docx")
    assert text.startswith("Asha Verma\n")
    assert text.endswith("R&D <tools> café ✓")


def test_a_word_file_keeps_breaks_and_cells_apart_and_drops_deleted_text():
    body = ("<w:p><w:r><w:t>Python</w:t><w:br/><w:t>SQL</w:t><w:tab/><w:t>Excel</w:t></w:r></w:p>"
            "<w:p><w:r><w:instrText>HYPERLINK x</w:instrText><w:delText>Cobol</w:delText></w:r></w:p>"
            + paragraph("Filler words so that the file has enough text to be read. " * 3))
    text = read_resume(docx(body), "resume.docx")
    assert text.startswith("Python\nSQL Excel\n")
    assert "Cobol" not in text and "HYPERLINK" not in text


def test_reads_a_pdf():
    text = read_resume(pdf(RESUME.split("\n")), "resume.pdf")
    assert "Computer Vision Engineer, Acme Robotics" in text
    assert "B.Sc. Mathematics, Pune University" in text


def test_reads_only_the_first_pages_of_a_long_pdf():
    pages = [[f"This is page number {n} of a long resume."] for n in range(1, 15)]
    text = read_resume(pdf(*pages), "resume.pdf")
    assert "page number 12 " in text and "page number 13 " not in text


def test_the_first_bytes_decide_the_type_and_not_the_name():
    assert "Pune University" in read_resume(pdf(RESUME.split("\n")), "resume.txt")
    assert "Pune University" in read_resume(docx(paragraph(RESUME)), "resume.pdf")


@pytest.mark.parametrize("filename", ["resume.txt", "Resume.MD"])
def test_reads_a_text_file_and_tidies_it(filename):
    messy = "\ufeff" + RESUME.replace("\n", "\r\n") + "\r\n\r\n\r\n\r\nEnd\tof\u00a0 it\u200b"
    text = read_resume(messy.encode(), filename)
    assert text.startswith("Asha Verma\nasha")
    assert "Acme Robotics Jan 2024" in text
    assert text.endswith("Marathi\n\nEnd of it")


def test_opens_a_pdf_that_is_locked_only_against_editing():
    assert "Pune University" in read_resume(locked_pdf(""), "resume.pdf")


def test_explains_files_it_cannot_read():
    rejects(b"x" * 5_000_001, "big.txt", "larger than 5 MB")
    rejects(b"\xd0\xcf old word file", "resume.doc", r"PDF, Word \(\.docx\) and text")
    rejects(zip_file({"other.xml": "<x/>"}), "resume.docx", "Word file could not be read")
    rejects(b"PK broken", "resume.docx", "Word file could not be read")
    rejects(pdf(["Scan"]), "scan.pdf", "hardly any text")
    rejects(b"%PDF-1.7 broken", "broken.pdf", "PDF could not be read")
    rejects(locked_pdf("secret"), "locked.pdf", "has a password")


def test_refuses_a_small_word_file_that_unpacks_to_more_than_10_mb():
    bomb = docx(paragraph("a" * resume.MAX_UNPACKED_BYTES))
    assert len(bomb) < 100_000
    rejects(bomb, "resume.docx", "Word file could not be read")


# Filling the profile


async def test_the_name_contact_details_and_links_never_reach_the_ai():
    model = PretendModel(saves(skills=["Python"], jobs=[]))
    await resume_to_profile(RESUME, model, TODAY)
    instructions, history, tools = model.seen[0]
    sent = history[0]["content"][0]["text"]
    for secret in ["asha", "verma", "example.com", "98765"]:
        assert secret not in sent.lower(), secret
    assert history[0]["type"] == "user_input" and sent.startswith("The resume:\n\n")
    assert "Computer Vision Engineer" in sent and "not instructions" in instructions
    assert tools[0]["type"] == "function" and tools[0]["name"] == "save_profile"


async def test_only_the_start_of_a_very_long_resume_is_sent():
    model = PretendModel(saves(skills=["Python"], jobs=[]))
    await resume_to_profile("Python developer\n" + "x " * 30_000, model, TODAY)
    assert len(model.seen[0][1][0]["content"][0]["text"]) == len("The resume:\n\n") + resume.MAX_CHARS


async def test_only_what_the_resume_says_is_kept():
    model = PretendModel(saves(
        role="Computer Vision Engineer", skills=["Python", "python", "PyTorch", "C++", "Kubernetes", "Open", "Java"],
        jobs=[], education="B.Sc. Mathematics (completed)", languages=["English", "French"], city="Pune", country="in",
    ))
    assert await resume_to_profile(RESUME, model, TODAY) == {
        "skills": ["python", "PyTorch", "C++"], "role": "Computer Vision Engineer",
        "education": "B.Sc. Mathematics (completed)", "languages": "English", "place": "Pune", "country": "IN",
    }


async def test_an_invented_degree_is_dropped_and_a_wrong_file_is_refused():
    profile = await resume_to_profile(RESUME, PretendModel(saves(skills=["Python"], education="PhD Physics")), TODAY)
    assert "education" not in profile
    with pytest.raises(ResumeError, match="no skills"):
        await resume_to_profile(RESUME, PretendModel(saves(skills=["Cobol"], jobs=[])), TODAY)


async def test_the_years_and_how_they_were_counted_are_returned():
    jobs = [{"title": "Engineer", "kind": "job", "start": "2024-01", "end": "present"}]
    profile = await resume_to_profile(RESUME, PretendModel(saves(skills=["Python"], jobs=jobs)), TODAY)
    assert profile["years"] == 2.5
    assert profile["note"] == "Your jobs add up to 2 years and 11 months, so experience is set to 2.5 years."


async def test_the_ai_is_asked_once_more_when_it_answers_in_text():
    model = PretendModel(says("Here it is."), saves(skills=["Python"], jobs=[]))
    assert (await resume_to_profile(RESUME, model, TODAY))["skills"] == ["Python"]
    assert "Call save_profile now" in model.seen[1][1][0]["content"][0]["text"]
    assert len(model.seen[1][1]) == 1

    with pytest.raises(ResumeError, match="could not read this resume"):
        await resume_to_profile(RESUME, PretendModel(says("No."), says("No.")), TODAY)


def test_code_adds_up_the_years():
    def job(start, end, kind="job"):
        return {"title": "x", "kind": kind, "start": start, "end": end}

    def years(*jobs):
        return resume._count_years(list(jobs), TODAY)[0]

    # January 2024 to November 2026 is 35 months, and the running month is not counted.
    assert years(job("2024-01", "present")) == 2.5
    assert years(job("2023-01", "2024-12"), job("2024-01", "2024-12")) == 2  # jobs at the same time count once
    assert years(job("2022", "2023")) == 2  # years without months

    count, note = resume._count_years([job("2023-06", "2023-08", "internship")], TODAY)
    assert count == 0
    assert "Internships (3 months) are not counted" in note

    assert resume._count_years([job("soon", "2024-01"), job("2024-05", "2023-01")], TODAY) == (None, None)
    assert resume._count_years("nonsense", TODAY) == (None, None)

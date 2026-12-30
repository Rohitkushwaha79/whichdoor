"""Tests for removing private details, ported from the extension's redact.test.ts and resume.test.ts."""

import pytest

from redact import redact, remove_keys, remove_personal_details

RESUME = """Asha Verma
asha.verma@example.com | +91 98765 43210 | linkedin.com/in/ashaverma | github.com/ashaverma
Pune, India

Computer Vision Engineer, Acme Robotics    Jan 2024 - Present
Built defect detection with Python, PyTorch and OpenCV. Asha Verma led the C++ port.
Intern, Blue Labs    Jun 2023 - Aug 2023

Education: B.Sc. Mathematics, Pune University, 2023
Languages: English, Hindi and Marathi"""


def test_removes_emails():
    assert redact("Write to hr.team+jobs@acme.co.in today") == "Write to [email removed] today"
    assert redact("mailto:a@b.com, or c@d.org.") == "mailto:[email removed], or [email removed]."


@pytest.mark.parametrize("number", [
    "9876543210", "98765 43210", "98765-43210", "+91 98765 43210", "+91-9876543210", "+919876543210",
    "+91 (98765) 43210", "09876543210", "919876543210", "91-9876543210", "987-654-3210", "022-2756 1234",
    "080-41234567", "+91 22 2756 1234", "+1 (415) 555-2671", "(415) 555-2671", "415-555-2671", "+44 20 7946 0958",
    "0044 20 7946 0958", "+33 1 23 45 67 89", "+65 6123 4567",
])
def test_removes_phone_numbers_in_indian_and_international_formats(number):
    assert redact(f"Call {number}.") == "Call [phone removed]."
    assert redact(f"Phone:{number}, or visit") == "Phone:[phone removed], or visit"


def test_removes_phone_numbers_next_to_each_other():
    assert redact("9876543210/9123456789") == "[phone removed]/[phone removed]"
    assert redact("9876543210,9123456789") == "[phone removed],[phone removed]"
    assert redact("+91 98765 43210 2024") == "[phone removed] 2024"
    assert redact("Contact no. 9876543210") == "Contact no. [phone removed]"


@pytest.mark.parametrize("text", [
    "2024-2027", "Batch of 2025/2026", "10-15 LPA", "₹12,00,000", "₹12,00,000 - ₹15,00,000", "₹60000-80000",
    "Salary 60000-80000", "INR 700000 to 900000", "$85,000-$95,000", "2026-12-25", "25-12-2026",
    "2026-12-25T10:30:00.000Z", "0-2 years", "10+ years", "24/7", "J12", "JR-9876543210", "Job ID: 7458839002",
    "Req 9876543210", "#9876543210", "C++ 2024", "Python 3.12.1", "1,000,000 users",
    "https://boards.greenhouse.io/acme/jobs/7458839002", "https://x.test/?gh_jid=9876543210", "9 AM - 6 PM",
    "1735112345678",
])
def test_leaves_years_salaries_dates_ranges_and_ids_alone(text):
    assert redact(text) == text


def test_removes_things_shaped_like_api_keys_and_nothing_similar():
    # None of these are real keys.
    # They are written in two halves, so the secret check does not mistake this file for a leak.
    keys = ["AIza" + "SyA-1234567890_abcdef", "AQ." + "Ab8RN6abcdefgh", "tvly-" + "dev-abcdef123456",
            "sk-" + "or-v1-0123456789abcdef"]
    for key in keys:
        assert remove_keys(f"key={key} end") == "key=[key removed] end"
    for text in ["risk-based-decision-making-skills", "sk-learn", "task-oriented-and-self-driven", "FAQ.About"]:
        assert remove_keys(text) == text


def test_the_name_contact_details_and_links_are_removed_but_the_rest_stays():
    safe = remove_personal_details(RESUME)
    for secret in ["Asha", "Verma", "ashaverma", "example.com", "98765"]:
        assert secret.lower() not in safe.lower(), secret
    for kept in ["Computer Vision Engineer", "C++", "B.Sc. Mathematics", "Jan 2024 - Present", "Pune"]:
        assert kept in safe


def test_a_heading_on_the_first_line_is_not_mistaken_for_a_name():
    assert "I am a Data Analyst" in remove_personal_details("Data Analyst\nI am a Data Analyst.")
    assert "Curriculum Vitae" in remove_personal_details("Curriculum Vitae\nText")


def test_a_name_in_an_indian_script_is_removed():
    assert remove_personal_details("आशा वर्मा\nPython, SQL") == "[name removed]\nPython, SQL"

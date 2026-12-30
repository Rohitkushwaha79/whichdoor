"""The cases of coverage.test.ts, soft-requirements.test.ts and the named-tools test, ported from the extension."""

import pytest

from doors import quote_is_in_text
from posting_lines import is_general_line, is_general, uncovered_lines, unlisted_tools


def check(text, quotes, expected):
    """Checks the lines found, and that each one can be copied back as a valid quote."""
    lines = uncovered_lines(text, quotes)
    assert lines == expected
    for line in lines:
        assert quote_is_in_text(line, text), line


def bullets(*lines):
    return "\n".join(f"- {line}" for line in lines)


# ---------- Skipped lines ----------


def test_the_reported_posting_skipped_lines_are_found():
    text = """About Peakflo
We have 10+ years of combined experience in finance.
What You'll Do
- Build agents for customers
Requirements
- Experience: 2+ years in software engineering, LLM fine-tuning, and prompt engineering
- Education: Degree in Computer Science
- Technical Skills: Strong proficiency in Python
- Experience with multiple LLM platforms and orchestration frameworks (e.g., LangChain, LlamaIndex)
- Strong knowledge of APIs and Git
Benefits
- Learning budget"""
    check(text, ["2+ years in software engineering", "Degree in Computer Science", "Strong proficiency in Python"], [
        "Experience with multiple LLM platforms and orchestration frameworks (e.g., LangChain, LlamaIndex)",
        "Strong knowledge of APIs and Git",
    ])


@pytest.mark.parametrize("heading", [
    "Requirements", "REQUIREMENTS:", "Job Requirements", "**Qualifications**", "## Skills & Experience", "Must have:",
    "Must-haves", "What you bring", "What you’ll bring:", "What we're looking for", "Who you are", "Required Skills",
    "Education and Experience", "Technical skills:", "What you'll need to succeed",
    "Minimum Qualifications (all levels)",
])
def test_requirement_headings(heading):
    for bullet in ["• ", "- ", "* ", "1. ", ""]:
        text = (f"The role\n{bullet}Sell shoes\n{heading}\n{bullet}Good with Tableau\n\n{bullet}Knows Git well\n"
                f"Benefits\n{bullet}Free lunch")
        check(text, ["Knows Git well"], ["Good with Tableau"])


@pytest.mark.parametrize("heading", [
    "Nice to have", "Preferred Qualifications:", "Bonus points", "Good to have skills", "Responsibilities",
    "What you'll do:", "Benefits", "Why join us?", "About Acme", "How to apply",
])
def test_not_a_requirements_heading(heading):
    check(f"Requirements\n- Knows Git well\n{heading}\n- Work with Tableau", ["Knows Git well"], [])


def test_headings_from_real_postings():
    check("💻 What we’re Looking For:\nWe are seeking a motivated engineer to join our dynamic team.\n"
          f"💪 What you’ll do\n{bullets('Design prompts')}\n"
          "🕵️‍♀️ Who we’re looking for\n"
          f"{bullets('Technical Skills: Strong proficiency in Python', 'Familiarity with cloud platforms')}\n"
          f"➕ We’re Particularly Interested In People Who Have:\n{bullets('Experience with LangChain')}\n"
          f"🙂Benefits :\n{bullets('Career growth')}",
          ["Strong proficiency in Python"], ["Familiarity with cloud platforms"])
    check(f"Key Responsibilities:\n{bullets('Solve problems')}\nRequired Skills & Abilities:\n"
          f"{bullets('2-4 years in engineering', 'Strong foundation in APIs')}\nNice to Have:\n"
          f"{bullets('Experience with Docker')}\nWhy Join Refold AI?\n{bullets('Fast growth')}",
          ["2-4 years in engineering"], ["Strong foundation in APIs"])
    check(f"Requirements\nQualifications & Desired Skills\n{bullets('Knows Git well')}\nBenefits\n{bullets('Lunch')}",
          [], ["Knows Git well"])
    check(f"Key Responsibilities\nAgentic Systems & LLM Engineering\n{bullets('Build tools')}\n"
          f"Requirements\nExperience & Mindset\n{bullets('Knows Java')}\nMust-Have Technical Stack\n"
          f"{bullets('Languages: Python and SQL')}\nDomain Competency (Finance Focus)\n{bullets('Knows finance')}\n"
          f"Nice-to-Haves & Certifications\n{bullets('Azure AI Engineer')}\nWhat This Role Is NOT\n"
          f"{bullets('Not a research role')}",
          [], ["Knows Java", "Languages: Python and SQL", "Knows finance"])


def test_short_lines_are_covered_only_by_the_same_line():
    text = "Requirements\n- SQL\n- R\n- Strong NoSQL knowledge"
    check(text, ["R"], ["SQL", "Strong NoSQL knowledge"])
    check(text, ["SQL", "R"], ["Strong NoSQL knowledge"])
    check(text, ["Strong NoSQL knowledge"], ["SQL", "R"])
    check(text, ["SQL\n- R\n- Strong NoSQL knowledge"], [])


def test_general_qualities_and_office_tools_are_not_raised():
    check("Requirements\n- Great team player, quick learner\n- Problem solving skills\n"
          "- Basic proficiency in MS Office / Google Workspace (Sheets, Docs, Slides)\n- Knows Tally\n"
          "- Communication and SQL skills", [], ["Knows Tally", "Communication and SQL skills"])


def test_a_heading_joined_to_its_first_line():
    check("Requirements:Previous experience in retail\nKnows Git well\nResponsibilities:Sell shoes\nClean the shop",
          [], ["Requirements:Previous experience in retail", "Knows Git well"])


def test_a_whole_posting_on_one_line():
    check("We sell shoes. Requirements: Knows Git well. Good with Tableau. Looker is a plus. Benefits: Free lunch. "
          "Nice people.", ["Knows Git well"], ["Good with Tableau."])


def test_without_headings_only_strong_wording_counts():
    check("""We sell shoes and have 20+ years in the market.
You will talk to customers.
You need 3+ years in sales.
Candidates must have a driving licence.
Proficiency in Tally. Tableau is preferred.
A degree in commerce is required.
2-4 years of experience.
No prior experience required.
We are looking for 5+ years in retail.""", [], [
        "You need 3+ years in sales.", "Candidates must have a driving licence.", "Proficiency in Tally.",
        "A degree in commerce is required.", "2-4 years of experience.", "We are looking for 5+ years in retail.",
    ])


def test_strong_wording_is_ignored_in_optional_and_company_sections():
    check("Nice to have\n- 3+ years in sales\nBenefits\n- 2+ years of service required for a bonus trip", [], [])


def test_either_may_contain_the_other_ignoring_spacing_case_and_dashes():
    text = "Requirements\n• Strong SQL – and Excel\n• Knows Git well"
    check(text, ["strong sql - and"], ["Knows Git well"])
    check(text, ["Strong SQL - and Excel\nKnows Git well"], [])


def test_at_most_8_lines_clear_ones_first_and_long_ones_cut_between_words():
    many = bullets(*(f"Quality number {n}" for n in range(12)))
    lines = uncovered_lines(f"Requirements\n{many}\n- 3+ years in sales", [])
    assert len(lines) == 8
    assert lines[0] == "3+ years in sales"
    long = "Requirements\n- " + "knows many things " * 30
    [line] = uncovered_lines(long, [])
    assert len(line) <= 200 and quote_is_in_text(line, long)


def test_text_without_requirements_gives_nothing():
    for text in ["", "\n\n", "We sell shoes.", "Requirements", "Requirements:\nBenefits:"]:
        check(text, [], [])


# ---------- General qualities ----------


def general(needs, quote=None, kind="skill"):
    return is_general({"type": kind, "needs": needs, "quote": needs if quote is None else quote})


@pytest.mark.parametrize("needs", [
    "Problem Solving (Intermediate)", "Analytical skills and aptitude for data", "Ms. PowerPoint (Basic)",
    "proficient with G suite tools", "Basic proficiency in MS Office / Google Workspace (Sheets, Docs, Slides)",
    "track record of setting goals and exceeding them", "Excellent written and verbal communication skills",
    "critical thinking", "attention to detail", "detail-oriented", "teamwork", "team player", "time management",
    "Organisational skills", "organization", "adaptability", "ownership", "self-motivated", "curiosity", "coachable",
    "interpersonal skills", "multitasking", "strong work ethic", "quick learner",
    "Clear communication with technical and non-technical stakeholders", "Microsoft Word", "Outlook and email",
    "typing", "Basic computer skills", "Excel", "MS Excel, Word",
])
def test_general_qualities_and_office_tools_never_block(needs):
    assert general(needs)


@pytest.mark.parametrize("needs", [
    "SQL", "Tally", "Salesforce", "Advanced PowerPoint", "PowerPoint (expert)", "Excel macros", "Advanced Excel",
    "Excel pivot tables", "stakeholder management in banking, 3 years", "team management", "product ownership",
    "email marketing", "WordPress", "Google Ads", "data analysis", "analytics", "technical writing",
    "willingness to travel", "office administration", "computer vision", "Microsoft Dynamics",
    "English communication", "typing 40 wpm", "track record in sales", "corporate communications",
    "project management", "communication and SQL", "driving licence", "",
])
def test_real_requirements_still_block(needs):
    assert not general(needs)


def test_the_quote_can_show_that_a_plain_name_is_a_specific_demand():
    assert not general("Excel", "Excel with VBA and macros")
    assert not general("PowerPoint", "Advanced knowledge of PowerPoint")
    assert general("PowerPoint", "Good with PowerPoint. Advanced SQL.")


def test_a_vague_name_is_judged_by_its_quote_only_when_the_quote_names_nothing_concrete():
    assert general("aptitude", "Analytical skills and aptitude for data")
    assert not general("SQL", "Good communication skills")
    assert not general("exceeding", "Proven track record of exceeding goals in banking")


def test_degrees_languages_locations_and_years_are_never_general():
    assert not general("communication", "Degree in communication", "degree")
    assert not general("communication", "English communication", "language")
    assert not general("teamwork", "3+ years of teamwork", "experience")
    assert general("track record of exceeding goals", kind="experience")


def test_wanting_to_do_something_never_blocks_but_doing_it_does():
    for needs in ["Interest in HR", "Passion for teaching", "Strong interest in robotics",
                  "Active listening and empathy", "Email writing skills", "Strong follow-up skills",
                  "Able to follow structured guidelines and apply them consistently", "reliability"]:
        assert general(needs), needs
    assert general("Learning and Development", "- Must have interest or passion in Learning and Development")
    for needs in ["Interest rate models", "HR processes", "Technical writing", "Patient care",
                  "Follow-up sales calls", "Site reliability engineering", "Writing brand guidelines"]:
        assert not general(needs), needs
    assert not general("SQL", "Interest in data, and strong SQL"), "the same line also asks for a real skill"


# ---------- Named tools ----------


def test_short_tool_names_are_not_found_inside_other_words():
    def find(quote):
        return unlisted_tools([{"type": "skill", "needs": "x", "quote": quote}], [])

    assert find("Go through R&D reports, and go to market") == []
    assert find("Rust, Go or C++") == ["C++", "Go", "Rust"]
    assert find("SQL, Python, R, PySpark") == ["SQL", "PySpark", "Python", "R"]
    assert find("JavaScript and MySQL") == ["MySQL", "JavaScript"]


def test_go_counts_inside_a_list():
    def find(quote):
        return unlisted_tools([{"type": "skill", "needs": "x", "quote": quote}], [])

    for quote in ["Python/Go", "Python,Go.", "(Go)", "Java or Go", "Java and Go", "Golang"]:
        assert "Go" in find(quote), quote
    for quote in ["Go to market", "Willing to Go the extra mile"]:
        assert "Go" not in find(quote), quote


def test_a_special_hyphen_from_a_web_page_still_reads_as_a_general_quality():
    assert is_general_line("Excellent analytical and problem\u2011solving abilities.")


@pytest.mark.parametrize("needs, line, general", [
    ("reading skills", "Proficient reading skills required", True),
    ("PC keyboarding", "Basic PC keyboarding skills required", True),
    ("blueprint reading", "Blueprint reading is required", False),
    ("meter reading", "Meter reading experience", False),
])
def test_reading_and_keyboarding_are_everyday_basics_but_a_trade_reading_skill_is_not(needs, line, general):
    assert is_general({"type": "skill", "needs": needs, "quote": line}) is general

"""Looking at single lines of a posting: which ones the AI may have skipped, and which ones never block anyone.

doors.py uses this to question the AI. Nothing here decides a verdict by reading a posting, except that
general qualities and everyday office tools never close a door. Ported from the extension
(coverage.ts, soft-requirements.ts, named-tools.ts).

The imports from doors are inside the functions, because doors.py imports this file.
"""

import re
import unicodedata

# ---------- General qualities: they never block ----------

# Nobody can check these from a profile, and postings list them for almost every job.
GENERAL_QUALITIES = re.compile(r"\b(?:" + "|".join([
    "communications?", "communicat(?:e|or)", "problem[- ]solv(?:ing|er)",
    "(?:analytical|critical|logical) (?:thinking|reasoning|mindset)", "analytical", "aptitude",
    "attention to detail", "detail[- ]orient(?:ed|ation)", "team ?work(?:ing)?", "team[- ]player",
    "collaborat(?:ion|ive)", "time[- ]management", "organi[sz]ation(?:al)?", "(?:well[- ])?organi[sz]ed",
    "adaptab(?:le|ility)", "flexib(?:le|ility)", "ownership", "(?:self[- ])?motivat(?:ed|ion)", "self[- ]starter",
    "curio(?:us|sity)", "coachab(?:le|ility)", "interpersonal", "multi[- ]?task(?:ing)?", "work ethic",
    "positive attitude", "(?:quick|fast) learner", "willingness to learn", "eager(?:ness)? to learn",
    "(?:active )?listening", "empath(?:y|etic)", "patien(?:t|ce)", "organi[sz]ing", "follow[- ]?ups?", "accuracy",
    "reliab(?:le|ility)", "follow(?:ing)? (?:structured |written |clear )?(?:guidelines|instructions|directions)",
    "track record", "goals?", "goal[- ]oriented", "reading(?: comprehension)?",
]) + r")\b")

OFFICE_TOOLS = re.compile(r"\b(?:" + "|".join([
    r"(?:ms|microsoft)\.? office(?: suite)?(?: 365)?", "office 365", "google workspace", "g[- ]?suite",
    "google (?:docs|sheets|slides|drive|calendar)", "gmail", "outlook", "power ?point", "word(?: processing)?",
    "docs", "sheets", "slides", "excel", "spreadsheets?", "e-?mails?", "typing",
    "(?:(?:pc|computer) )?keyboarding",
    "(?:basic )?computer (?:skills|literacy|knowledge|proficiency)",
]) + r")\b")

ADVANCED = r"(?:advanced|expert\w*|master\w*)"
SPECIFIC_EXCEL = re.compile(r"\b(?:macros?|vba|pivots?|[vx]-?lookups?|formulas?|power query|model?ling)\b")

# Wanting to do something is not a skill, so "interest in HR" never blocks. "Interest rate models" is a real one.
INTEREST = re.compile(
    r"^\W*(?:(?:must|should|have|has|having|an?|keen|strong|genuine|deep|real|be) )*"
    r"(?:interest(?:ed)?|passion(?:ate)?|enthusias(?:m|tic))(?: (?:or|and) (?:interest|passion|enthusiasm))?"
    r" (?:in|for|about)\b")

# Words that add nothing of their own. A word that is not here, such as "sales" or "SQL", makes the requirement real.
FILLER = set((
    "a an and or the of in on with for to as at your our you is are be have has using use etc other such both "
    "basic intermediate good strong great excellent exceptional outstanding solid clear effective high highly proven "
    "demonstrated skill skills skilled able ability abilities apply them consistently proficiency proficient "
    "knowledge familiarity familiar understanding working level sense soft tools tool applications apps software "
    "suite ms microsoft google written writing verbal oral spoken setting meeting achieving exceeding them success "
    "technical non data team teams people client clients customer customers stakeholders colleagues"
).split())


def _words_of(text: str) -> list[str]:
    return re.findall(r"(?:[^\W_]|[+#])+", text)


def _real_words(text: str) -> list[str] | None:
    """The words that name something concrete. None when the text mentions no general quality or everyday tool."""
    rest = GENERAL_QUALITIES.sub(" ", OFFICE_TOOLS.sub(" ", text))
    return None if rest == text else [word for word in _words_of(rest) if word not in FILLER]


def _demands_more(name: str, line: str) -> bool:
    """"Advanced PowerPoint" and "Excel with macros" are real skills, even if the AI only wrote the tool's name."""
    both = f"{name}\n{line}"
    for found in OFFICE_TOOLS.finditer(name):
        tool = found[0]
        if re.search("excel|spreadsheet", tool) and SPECIFIC_EXCEL.search(both):
            return True
        literal = tool.replace(".", r"\.")
        before = rf"\b{ADVANCED}[^\w.;\n]+(?:\w+[^\w.;\n]+){{0,3}}{literal}"
        after = rf"{literal}[^\w.;\n]+{ADVANCED}"
        if re.search(f"{before}|{after}", both):
            return True
    return False


def is_general(requirement: dict) -> bool:
    """Whether a requirement is only a general quality, such as teamwork, or an everyday office tool, such as basic
    PowerPoint. It must consist of nothing else, so "team management" and "email marketing" are real."""
    # Web pages write "problem-solving" with several kinds of hyphen, so they are all made the plain one.
    kind = requirement["type"]
    name, line = (re.sub("[\u2010-\u2015\u2212]", "-", requirement[key].lower()) for key in ("needs", "quote"))
    if kind in ("degree", "language", "location"):
        return False
    if kind == "experience" and re.search(r"\d", line):
        return False
    if INTEREST.search(name) or (INTEREST.search(line) and not re.search(r"[,;.]\s*\w", line)):
        return True

    left = _real_words(name)
    is_just_that = left == []
    # The quote decides only for a name made of the quote's own words. "SQL" with a quote about teamwork stays real.
    if not is_just_that and _real_words(line) == []:
        line_words = _words_of(line)
        is_just_that = all(word in line_words for word in (_words_of(name) if left is None else left))
    return is_just_that and name.strip() != "" and not _demands_more(name, line)


def is_general_line(line: str) -> bool:
    """Whether a whole posting line is only about general qualities and everyday tools."""
    return is_general({"type": "other", "needs": line, "quote": line})


# ---------- Named tools the AI did not list ----------

# Common tools, by the name postings use. The list only decides what to ask the AI about, never a verdict,
# so a tool that is missing here costs one question and not a wrong answer.
TOOLS = [
    "SQL", "NoSQL", "MySQL", "PostgreSQL", "MongoDB", "Oracle", "PL/SQL", "Snowflake", "BigQuery", "Redshift",
    "Databricks", "Hadoop", "Spark", "PySpark", "Kafka", "Airflow", "dbt",
    "Python", "R", "Java", "JavaScript", "TypeScript", "C++", "C#", "Go", "Rust", "Scala", "PHP", "Ruby", "Kotlin",
    "Swift", "MATLAB", "SAS", "SPSS", "VBA",
    "Tableau", "Power BI", "Looker", "Metabase", "Qlik", "Alteryx", "SAP", "Salesforce", "HubSpot", "Tally", "Jira",
    "Figma", "Photoshop", "Google Analytics",
    "AWS", "Azure", "GCP", "Docker", "Kubernetes", "Terraform", "Jenkins", "Git", "Linux", "Unix",
    "React", "Angular", "Vue", "Node.js", "Django", "Flask", "FastAPI", "Spring",
    "PyTorch", "TensorFlow", "Keras", "scikit-learn", "OpenCV", "Pandas", "NumPy", "Hugging Face", "LangChain",
    "LlamaIndex",
]


def _pattern(tool: str) -> re.Pattern:
    # "Go" is also a verb, so it counts only inside a list, such as "Rust, Go or Python".
    # Python needs a look-behind of one fixed length, so each way into the list has its own.
    if tool == "Go":
        return re.compile(
            r"\bGolang\b|(?:(?<=[,/(])|(?<=[,/(]\s)|(?<=\bor )|(?<=\band ))Go(?=\s?[,/)]| or\b| and\b|\.?$)",
            re.MULTILINE)
    name = re.escape(tool).replace("\\ ", r"\s?")
    return re.compile(rf"(?<![\w+#&/.-]){name}(?![\w+#&-])", 0 if tool == "R" else re.IGNORECASE)


PATTERNS = [(tool, _pattern(tool)) for tool in TOOLS]


def unlisted_tools(requirements: list[dict], skills: list[str]) -> list[str]:
    """Tools named in the lines the AI quoted, that it did not list and the user does not have."""
    from doors import has_skills

    lines = "\n".join(requirement["quote"] for requirement in requirements)
    listed = "\n".join(requirement["needs"] for requirement in requirements)
    return [tool for tool, pattern in PATTERNS
            if pattern.search(lines) and not pattern.search(listed) and not has_skills(tool, skills)]


# ---------- Requirement lines that no quote covers ----------

MAX_LINES = 8
MAX_LINE_CHARS = 200

BULLET = re.compile(r"(?:[-*•·●▪◦‣–—✓✔➢]+\s*|\d{1,2}[.)]\s+)")
# The three characters before the dot keep "e.g. Python" and "Sr. Analyst" together.
SENTENCE_END = re.compile(r"(?<=(?:[^\W_]|[)%+]){3}[.;!?])\s+")

# What the lines under a heading are about is one of: "requirements", "duties", "optional", "company".
# "duties" may still contain a clear requirement; the last two never do.
NAMED = (
    "(?:requirements?|qualifications?|must[- ]haves?|skills?|skill ?sets?|education|experience"
    "|eligibility(?: criteria)?|profile|background|competenc(?:y|ies)|expertise|knowledge|certifications?)")
KIND = (
    "(?:(?:job|key|basic|minimum|core|technical|required|essential|mandatory|your|the|our|candidate|role|position"
    "|professional|educational|academic|work|relevant|general|other|soft) )*")
REQUIREMENTS = re.compile(rf"^{KIND}{NAMED}(?:(?: ?[,&/] ?| and | ){KIND}{NAMED})*(?: (?:required|needed))?$")
REQUIREMENT_PHRASES = re.compile(
    r"^(?:what you(?:'ll| will|'ve)? (?:bring|need|have|got)\b|what we(?:'re| are)? (?:look|seek|expect|need|want)"
    r"|who (?:you are|are you|we(?:'re| are) looking for)|about you\b|(?:our |the )?ideal candidate"
    r"|you(?:'ll| will| should| must)? (?:have|bring|need|are)$"
    r"|you(?: might| may|'re| are) (?:be )?(?:a (?:good |great )?fit|right for))")
OPTIONAL = re.compile(
    r"\b(?:preferred|preferably|nice[- ]to[- ]haves?|a (?:\w+ )?plus|bonus|good[- ]to[- ]haves?|desirable|desired"
    r"|optional|(?:particularly|especially) interested|an? (?:added )?advantage)\b")
COMPANY = re.compile(
    r"^(?:about (?!the (?:role|job|position)|this (?:role|job|position)|you\b|\d)"
    r"|(?:our |the |key )?(?:benefits|perks|culture|mission|values|company|compensation|salary|ctc)\b"
    r"|what (?:we (?:offer|do|provide)|you(?:'ll| will)? get)|what's in it|why\b|who we are|how (?:to apply|we)"
    r"|pay(?: range)?$|interview|hiring process|application process|equal|diversity|disclaimer|next steps)")
DUTIES = re.compile(
    r"^(?:about (?:the|this) "
    r"|(?:(?:key|your|main|job|the|core|primary|roles?|and|&) )*(?:responsibilit|duties|tasks|overview|summary"
    r"|description)"
    r"|(?:the |your )?role$|what you(?:'ll| will)? (?:do|be doing|work on|learn|own|build)|you will$|you'll$"
    r"|in this role|what this (?:role|job)|your success|performance|as an? |day[- ]to[- ]day|your impact|location"
    r"|job type|employment|department|industry|shift|schedule|working hours|posted|openings)")

# Used only where the layout already shows a heading, because these words are common in ordinary lines too.
LOOSE_REQUIREMENTS = re.compile(
    r"\b(?:requirements?|required|qualifications?|must[- ]haves?|skills?|experience|education|competenc(?:y|ies)"
    r"|criteria)\b")

STRONG = re.compile(
    r"\bmust[- ]have\b|\bmust (?:be|know|possess|hold)\b|\brequire[sd]\b|\bmandatory\b"
    r"|\b(?:minimum|at least)(?: of)? \d|\d\s*\+\s*(?:years?|yrs?)\b|\d\s*(?:-|to)\s*\d+\s*(?:years?|yrs?)\b"
    r"|\d (?:years?|yrs?)'? (?:of )?(?:[\w-]+ ){0,3}experience\b|\bproficien(?:cy|t) (?:in|with)\b|\bdegree in\b"
    r"|\b(?:bachelor|master)'?s?\b.*\bdegree\b")
# Sentences that present the job, which some postings put under "What we're looking for".
INTRODUCTION = re.compile(r"^(?:we|in this role|you(?:'ll| will)|as an?)\b")
NOT_NEEDED = re.compile(r"\b(?:no|not|isn't|without)\b.{0,40}\brequired\b")
# "We have 10+ years in the market", but not "We are looking for 3+ years".
ABOUT_COMPANY = re.compile(
    r"^(?!.*\b(?:you|your|looking for|seeking|candidates?|applicants?)\b).*\b(?:we|we've|we're|our|founded)\b")


def _simplify(text: str) -> str:
    text = re.sub(r"[\u2018\u2019]", "'", text.lower())
    return re.sub(r"[\u2010-\u2015]", "-", text).strip()


def _is_short(label: str) -> bool:
    return len(re.split(r"\s+", label)) <= 9 and not label.strip().endswith((".", ";"))


def _heading_section(label: str, has_colon: bool, looks_like_heading: bool) -> str | None:
    """None when the text is not a heading we know."""
    if not _is_short(label):
        return None
    # Some postings put an emoji before each heading.
    full = re.sub(r"^[\W_]+", "", re.sub(r"[*_#]", "", _simplify(label)))
    name = re.sub(r"[\s:.!?…-]+$", "", re.sub(r"\([^)]*\)", "", full))
    name = re.sub(r"\s+", " ", name).strip()
    if not name:
        return None
    if OPTIONAL.search(full) and (has_colon or looks_like_heading or len(name.split(" ")) <= 4):
        # "Qualifications & Desired Skills" holds must-haves too. "Preferred Skills" and "Skills (preferred)" do not.
        first = re.split(r"\s*[&/,+]\s*|\s+and\s+", full)[0]
        return "requirements" if REQUIREMENTS.search(first) or first == "required" else "optional"
    if REQUIREMENTS.search(name) or REQUIREMENT_PHRASES.search(name):
        return "requirements"
    if COMPANY.search(name):
        return "company"
    if DUTIES.search(name):
        return "duties"
    if looks_like_heading and LOOSE_REQUIREMENTS.search(name):
        return "requirements"
    return None


def _sentences(text: str):
    """One sentence at a time, because one line can hold a must-have and a nice-to-have."""
    start = 0
    for gap in SENTENCE_END.finditer(text):
        # A new sentence starts with a capital letter.
        if unicodedata.category(text[gap.end():gap.end() + 1] or " ") == "Lu":
            yield text[start:gap.start()]
            start = gap.end()
    yield text[start:]


def _readable_lines(text: str):
    """Yields (sentence, is it a bullet, does it introduce a list)."""
    lines = [line.strip() for line in re.split(r"[\r\n]+|\s+(?=[•●▪➢])", text)]
    lines = [line for line in lines if line]
    for index, line in enumerate(lines):
        # "**Skills**" is bold text, not a bullet.
        bullet = None if line.startswith("**") else BULLET.match(line)
        body = line[bullet.end():] if bullet else line
        next_line = lines[index + 1] if index + 1 < len(lines) else ""
        introduces_list = not bullet and bool(BULLET.match(next_line))
        for sentence in _sentences(body):
            if sentence.strip():
                yield sentence.strip(), bool(bullet), introduces_list


def _split_label(line: str) -> tuple[str, str | None]:
    """"Skills: Python" gives ("Skills", "Python"). The second part is None without a colon."""
    found = re.search(r"^([^:]{2,60}):(?!//)[\s*_]*(.*)$", line)
    return (found[1], found[2]) if found else (line, None)


def _requirement_lines(text: str):
    """Yields (line that looks like a must-have, is it clearly worded)."""
    section = "duties"
    for line, is_bullet, introduces_list in _readable_lines(text):
        label, rest = _split_label(line)
        looks_like_heading = not is_bullet and (introduces_list or rest == "")
        heading = None
        if not (is_bullet and rest):
            heading = _heading_section(label, rest is not None, looks_like_heading)
        if heading:
            section = heading
            if not rest:
                continue

        plain = _simplify(line)
        if OPTIONAL.search(plain):
            continue
        strong = bool(STRONG.search(plain)) and not NOT_NEEDED.search(plain) and not ABOUT_COMPANY.search(plain)
        # A subheading we do not know, such as "Domain Knowledge", belongs to the section it is in.
        if looks_like_heading and not strong and _is_short(label):
            continue
        # A bullet such as "Technical Skills: Python" is a requirement wherever it stands.
        labelled = is_bullet and rest is not None and _heading_section(label, True, False) == "requirements"
        wanted = section == "requirements" and (strong or not INTRODUCTION.search(plain))
        if wanted or (section == "duties" and (strong or labelled)):
            yield line, strong


def _is_same_line(quote: str, line: str) -> bool:
    """Either may be part of the other. Very short texts must be equal, because "R" and "SQL" are part of many
    other words."""
    from doors import QUOTE_MIN

    if quote == line:
        return True
    return (len(line) >= QUOTE_MIN and line in quote) or (len(quote) >= QUOTE_MIN and quote in line)


def _quotable(line: str) -> str:
    """The AI may copy this line as a quote, so it is cut only where a word ends and nothing is added."""
    return line if len(line) <= MAX_LINE_CHARS else re.sub(r"\S+$", "", line[:MAX_LINE_CHARS]).rstrip()


def uncovered_lines(text: str, quotes: list[str]) -> list[str]:
    """Lines that look like must-haves and that no quote covers, word for word.

    This only points the AI at lines it may have skipped. It never decides what a line means or whether it is
    met, so a wrong guess costs one extra call and never a wrong verdict.
    """
    from doors import normalise_quote

    parts = [part for quote in quotes for part in [quote, *re.split(r"[\r\n]+", quote)]]
    covered = [key for key in map(normalise_quote, parts) if key]
    missed = {}
    for line, strong in _requirement_lines(text):
        key = normalise_quote(line)
        if key and not any(_is_same_line(quote, key) for quote in covered) and not is_general_line(line):
            missed[key] = (line, strong)
    lines = list(missed.values())
    # With too many to show, clearly worded requirements matter most.
    if len(lines) > MAX_LINES:
        lines.sort(key=lambda found: not found[1])
    return [_quotable(line) for line, _ in lines[:MAX_LINES]]

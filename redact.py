"""Takes private details out of text, before it is sent to the AI or written to a log."""

import re
import unicodedata

# re.ASCII keeps \w, \d and \b to plain English letters and digits, as the extension's patterns meant them.
URL = re.compile(r"""https?://[^\s"'<>)\]]+""")
EMAIL = re.compile(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+", re.ASCII)

# Each pattern needs a sign that the digits are a phone number, so that years, salaries and IDs are left alone.
PHONE_PATTERNS = [
    r"(?:\+|\b00)91(?:[ .-]{0,3}\d){10}",  # +91 98765 43210
    r"(?:\+|\b00)\d{1,3}(?:[ .-]?\(?\d{1,5}\)?){2,5}",  # +1 (415) 555-2671, 0044 20 7946 0958
    r"(?:\b0|\b91[ -]?)[6-9]\d{9}",  # Indian mobile with an attached prefix: 09876543210
    r"(?:\b(?:0|91)[ -]?)?\b[6-9]\d{4}[ -]?\d{5}",  # Indian mobile: 98765 43210
    r"\b[6-9]\d{2}[ -]\d{3}[ -]\d{4}",  # 987-654-3210
    r"\b0\d{2,4}[ -]\d{3,4}[ -]?\d{4}",  # Indian landline: 022-2756 1234
    r"(?:\(\d{3}\) ?|\b\d{3}[.-])\d{3}[.-]\d{4}",  # (415) 555-2671
]
PHONE = re.compile("|".join(f"(?:{pattern})" for pattern in PHONE_PATTERNS), re.ASCII)

# \Z is the very end of the text. A $ would also match before a last line break.
BEFORE_AN_ID = re.compile(r"(?:\b(?:id|ref|reference|req|requisition|job|code)|#)\W{0,4}\Z", re.ASCII | re.I)
BEFORE_MONEY = re.compile(r"(?:[₹$€£]|\b(?:rs|inr|usd)\.?) ?\Z", re.ASCII | re.I)
# The digits continue a word, a longer number, or an ID such as JR-9876543210.
PART_BEFORE = re.compile(r"(?:\w|(?:^|\D)\d{1,6}[.,/-]|\b[A-Z]{1,5}-)\Z", re.ASCII)
PART_AFTER = re.compile(r"(?:\w|[.-]\d|,\d{2,3}\b)", re.ASCII)
ROUND_RANGE = re.compile(r"\d+00[ -]\d+00", re.ASCII)  # 60000-80000 is a salary

API_KEY = re.compile(r"(?<![\w-])(?:AIza[\w-]{8,}|AQ\.[\w.-]{8,}|tvly-[\w-]{6,}|sk-[\w-]{16,})", re.ASCII)

# Not \b here: a link must still be found when it is written straight after a letter such as é.
LINK = re.compile(r"(?:https?://|www\.)\S+|(?<![A-Za-z0-9_])(?:linkedin|github|gitlab|kaggle|medium)\.(?:com|in)/\S+",
                  re.I)
# Words that show a first line is a heading and not a name.
HEADING = re.compile(
    r"\b(?:resume|cv|curriculum|profile|engineer|developer|analyst|scientist|manager|designer|student)\b",
    re.ASCII | re.I)


def redact(text: str) -> str:
    """Removes email addresses and phone numbers."""
    result, end = "", 0
    # Links are kept as they are, because the numbers in them are job IDs.
    for link in URL.finditer(text):
        result += _remove_phones(text[end:link.start()]) + link.group()
        end = link.end()
    return EMAIL.sub("[email removed]", result + _remove_phones(text[end:]))


def remove_keys(text: str) -> str:
    """Removes anything shaped like an API key."""
    return API_KEY.sub("[key removed]", text)


def remove_personal_details(text: str) -> str:
    """Removes the name, email, phone number and links, none of which are needed to find jobs."""
    result = LINK.sub("[link removed]", redact(text))
    # A resume nearly always starts with the person's name.
    first = result.strip().split("\n")[0].strip()
    if _looks_like_a_name(first):
        result = re.sub(re.escape(first), "[name removed]", result, flags=re.I)
    return result


def _remove_phones(text: str) -> str:
    def check(found: re.Match) -> str:
        """A run of digits is removed only when what surrounds it does not explain it in another way."""
        match = found.group()
        before = text[max(0, found.start() - 16):found.start()]
        after = text[found.end():]
        digits = len(re.sub(r"[^0-9]", "", match))
        if match.startswith("+"):
            return "[phone removed]" if digits >= 8 and not re.search(r"\w\Z", before, re.ASCII) else match

        part_of_something_else = PART_BEFORE.search(before) or PART_AFTER.match(after)
        is_phone = (10 <= digits <= 15 and not part_of_something_else and not ROUND_RANGE.fullmatch(match)
                    and not BEFORE_AN_ID.search(before) and not BEFORE_MONEY.search(before))
        return "[phone removed]" if is_phone else match

    return PHONE.sub(check, text)


def _looks_like_a_name(line: str) -> bool:
    """Two to four words made of letters (of any language), and not a heading."""
    words = line.split(" ")
    # Categories L are letters and M are the marks on them, which Indian scripts need.
    only_letters = all(word and all(c in ".'’-" or unicodedata.category(c)[0] in "LM" for c in word) for word in words)
    return 2 <= len(words) <= 4 and only_letters and not HEADING.search(line)

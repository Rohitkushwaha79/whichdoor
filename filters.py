"""The four filters. Code applies them, never the AI, so the AI cannot forget or bend one.

A filter that is not set is simply absent: {"posted": "week", "workplace": "remote"}.
"""

import re
import time
from datetime import datetime, timezone

# The choices in the form, in order. The words are also used for the AI and in the log.
FILTER_CHOICES = {
    "posted": {"day": "Past 24 hours", "week": "Past week", "month": "Past month"},
    "workplace": {"remote": "Remote", "office": "On-site or hybrid"},
    "type": {"full-time": "Full-time", "part-time": "Part-time", "contract": "Contract", "internship": "Internship"},
    "level": {"entry": "Entry level", "mid": "Mid level", "senior": "Senior"},
}

POSTED_DAYS = {"day": 1, "week": 7, "month": 30}
DAY_SECONDS = 86_400


def _any_case(pattern: str) -> re.Pattern:
    return re.compile(pattern, re.IGNORECASE)


REMOTE_PLACE = _any_case(r"^\W*(?:remote|work from home|wfh|any(?:where)?)\b")
SENIOR = _any_case(r"\b(?:senior|sr|principal|head|director|vp|lead(?!\s+gen))\b")
JUNIOR = _any_case(r"\b(?:intern|internship|trainee|freshers?|junior|jr|graduate|entry[\s-]level)\b")
REMOTE = _any_case(r"\b(?:remote|remotely|work from home|wfh|anywhere)\b")
OFFICE = _any_case(r"\b(?:hybrid|on[\s-]?site|in[\s-]office|office[\s-]based|work from office|wfo)\b")
TYPE_IN_TEXT = {
    "full-time": re.compile(r".", re.DOTALL),  # most postings do not bother to say it
    "part-time": _any_case(r"\bpart[\s-]?time\b"),
    "contract": _any_case(r"\b(?:contract|contractor|freelance|freelancer|temporary|fixed[\s-]term)\b"),
    "internship": _any_case(r"\b(?:interns?|internships?|trainees?)\b"),
}

# Job sites name the types in many ways, such as "Full Time", "FullTime", "Permanent" and "Intern".
# The order matters: "Part-time internship" is an internship.
TYPE_LABELS = (
    ("internship", _any_case(r"intern|trainee")),
    ("part-time", _any_case(r"part[\s_-]?time")),
    ("contract", _any_case(r"contract|freelance|temporary|fixed[\s_-]?term")),
    ("full-time", _any_case(r"full[\s_-]?time|permanent|regular")),
)


def read_filters(value) -> dict:
    """Keeps only known choices, because a form, saved data or a command line can hold anything."""
    if not isinstance(value, dict):
        return {}
    return {name: value[name] for name, choices in FILTER_CHOICES.items()
            if isinstance(value.get(name), str) and value[name] in choices}


def filter_texts(filters: dict) -> list[str]:
    """Such as ["Past week", "Remote"]."""
    return [choices[filters[name]] for name, choices in FILTER_CHOICES.items() if filters.get(name)]


def is_remote_place(place: str) -> bool:
    return bool(REMOTE_PLACE.search(place))


def preferred_city(profile: dict) -> str | None:
    """The city or area the user wants to work in. None when they only want remote work."""
    place = profile.get("place")
    if not place or profile.get("filters", {}).get("workplace") == "remote" or is_remote_place(place):
        return None
    return place


def job_type_of(label: str | None) -> str | None:
    if not label:
        return None
    return next((job_type for job_type, pattern in TYPE_LABELS if pattern.search(label)), None)


def _age_seconds(job: dict, now: float) -> float | None:
    """None when the job has no date, or one that makes no sense."""
    try:
        date = datetime.fromisoformat(job["date"]["value"])
    except (KeyError, TypeError, ValueError):
        return None
    if date.tzinfo is None:
        date = date.replace(tzinfo=timezone.utc)
    return now - date.timestamp()


def filter_mismatch(job: dict, filters: dict, now: float | None = None) -> str | None:
    """The words of the first filter that a job clearly does not match.

    Before the full text is known, only what is certain counts. A job the user pasted is never filtered.
    """
    if not filters or job.get("source") == "pasted":
        return None
    posted, workplace, job_type, level = (filters.get(name) for name in FILTER_CHOICES)
    title, location, text = job.get("title") or "", job.get("location") or "", job.get("text")

    if posted:
        age = _age_seconds(job, time.time() if now is None else now)
        if age is not None and age > POSTED_DAYS[posted] * DAY_SECONDS:
            return FILTER_CHOICES["posted"][posted]

    # Himalayas filters its jobs by type and level itself, and lists remote jobs only.
    is_himalayas = job.get("source") == "himalayas"
    headline = f"{title}\n{location}"
    everything = f"{headline}\n{text or ''}"
    if workplace == "remote" and not is_himalayas and text is not None and not REMOTE.search(everything):
        return FILTER_CHOICES["workplace"]["remote"]
    if workplace == "office" and (is_himalayas or (REMOTE.search(headline) and not OFFICE.search(everything))):
        return FILTER_CHOICES["workplace"]["office"]

    if job_type:
        # What the source states wins, then the title, then the text.
        stated = job.get("type") or job_type_of(title)
        wrong = stated != job_type if stated else text is not None and not TYPE_IN_TEXT[job_type].search(text)
        if wrong:
            return FILTER_CHOICES["type"][job_type]

    if level and not is_himalayas:
        senior, junior = SENIOR.search(title), JUNIOR.search(title)
        if {"entry": senior, "mid": senior or junior, "senior": junior}[level]:
            return FILTER_CHOICES["level"][level]
    return None


def apply_filters(jobs: list, filters: dict) -> tuple[list, int]:
    """Splits a search result into the jobs that fit and the number that do not."""
    fitting = [job for job in jobs if not filter_mismatch(job, filters)]
    return fitting, len(jobs) - len(fitting)


def with_filter_words(query: str, filters: dict) -> str:
    """Adds the filters to a web search, which has no such settings. Words already there are not repeated."""
    job_type, level = filters.get("type"), filters.get("level")
    words = [query]
    if filters.get("workplace") == "remote" and not REMOTE.search(query):
        words.append("remote")
    if job_type and job_type != "full-time" and not TYPE_IN_TEXT[job_type].search(query):
        words.append(job_type.replace("-", " "))
    if level == "entry" and job_type != "internship" and not JUNIOR.search(query):
        words.append("fresher")
    if level == "senior" and not SENIOR.search(query):
        words.append("senior")
    return " ".join(words)

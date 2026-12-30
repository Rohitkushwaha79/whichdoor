"""Your profile: what you are looking for, kept in one JSON file on your computer.

A "form" is what the page shows: every value is text, and an unset filter is "any".
A "profile" is what the rest of the app uses: checked values, and an unset filter is absent.
"""

import json
import math
import os
import re
from pathlib import Path

from filters import FILTER_CHOICES, filter_texts, read_filters

FILE = Path(__file__).resolve().parent / "data" / "profile.json"

# Two-letter code -> English name, in the order the page lists them (sorted by name).
COUNTRIES = {
    "AR": "Argentina", "AU": "Australia", "AT": "Austria", "BD": "Bangladesh", "BE": "Belgium", "BR": "Brazil",
    "BG": "Bulgaria", "CA": "Canada", "CL": "Chile", "CN": "China", "CO": "Colombia", "CR": "Costa Rica",
    "HR": "Croatia", "CY": "Cyprus", "CZ": "Czechia", "DK": "Denmark", "EG": "Egypt", "EE": "Estonia",
    "FI": "Finland", "FR": "France", "GE": "Georgia", "DE": "Germany", "GH": "Ghana", "GR": "Greece",
    "HK": "Hong Kong SAR China", "HU": "Hungary", "IS": "Iceland", "IN": "India", "ID": "Indonesia",
    "IE": "Ireland", "IL": "Israel", "IT": "Italy", "JP": "Japan", "KE": "Kenya", "LV": "Latvia",
    "LT": "Lithuania", "LU": "Luxembourg", "MY": "Malaysia", "MT": "Malta", "MX": "Mexico", "MA": "Morocco",
    "NP": "Nepal", "NL": "Netherlands", "NZ": "New Zealand", "NG": "Nigeria", "NO": "Norway", "PK": "Pakistan",
    "PE": "Peru", "PH": "Philippines", "PL": "Poland", "PT": "Portugal", "QA": "Qatar", "RO": "Romania",
    "SA": "Saudi Arabia", "RS": "Serbia", "SG": "Singapore", "SK": "Slovakia", "SI": "Slovenia",
    "ZA": "South Africa", "KR": "South Korea", "ES": "Spain", "LK": "Sri Lanka", "SE": "Sweden",
    "CH": "Switzerland", "TW": "Taiwan", "TH": "Thailand", "TN": "Tunisia", "TR": "Türkiye", "UG": "Uganda",
    "UA": "Ukraine", "AE": "United Arab Emirates", "GB": "United Kingdom", "US": "United States",
    "UY": "Uruguay", "VN": "Vietnam",
}

TEXT_FIELDS = ("role", "place", "education", "languages")

# "Try an example". The filters here are only there to make it a whole form: keep the ones the user chose.
EXAMPLE = {
    "role": "Data analyst", "skills": "Python, Excel", "years": "0", "country": "IN", "place": "remote",
    "education": "BSc Statistics", "languages": "English, Hindi",
    "posted": "any", "workplace": "any", "type": "any", "level": "any",
}


def split_skills(text: str) -> list[str]:
    """"Python, excel; SQL, python" becomes ["Python", "excel", "SQL"]. The first spelling of a skill wins."""
    skills = {}
    for skill in re.split(r"[,;\n]", text):
        skill = skill.strip()
        if skill:
            skills.setdefault(skill.lower(), skill)
    return list(skills.values())


def _text(value) -> str:
    return value.strip() if isinstance(value, str) else ""


def _years(value) -> float | None:
    """A number from 0 to 50, or None. The form sends text, and may send a number."""
    try:
        years = float(str(value))
    except ValueError:
        return None
    return years if 0 <= years <= 50 else None


def check_profile(form: dict) -> tuple[dict | None, dict]:
    """(profile, {}) when the form can be searched with, else (None, one message for each field to fix)."""
    role = _text(form.get("role"))
    skills = split_skills(_text(form.get("skills")))
    years = _years(form.get("years"))

    errors = {}
    if not role:
        errors["role"] = "Enter the job you want, such as Data analyst."
    if not skills:
        errors["skills"] = "Enter at least one skill."
    if years is None:
        errors["years"] = "Enter a number from 0 to 50. 0 is fine."
    if errors:
        return None, errors

    country = _text(form.get("country")).upper()
    profile = {
        "role": role,
        "skills": skills,
        "years": years,
        "country": country if re.fullmatch("[A-Z]{2}", country) else "IN",
        "place": _text(form.get("place")),
        "education": _text(form.get("education")),
        "languages": _text(form.get("languages")),
        "filters": read_filters(form),  # "any" is not a choice, so it drops out here
    }
    return profile, {}


def to_form(profile: dict | None) -> dict:
    """What the page shows for a saved profile, or an empty form when there is none."""
    profile = profile or {}
    filters = profile.get("filters", {})
    years = profile.get("years")
    form = {name: profile.get(name, "") for name in TEXT_FIELDS}
    form["skills"] = ", ".join(profile.get("skills", []))
    form["years"] = "" if years is None else f"{years:g}"
    form["country"] = profile.get("country", "IN")
    form.update({name: filters.get(name, "any") for name in FILTER_CHOICES})
    return form


def load_profile() -> dict | None:
    """None when there is no usable saved profile, so that the page still opens with an empty form."""
    try:
        saved = json.loads(FILE.read_text(encoding="utf-8"))
        skills, years = saved["skills"], saved["years"]
    except (OSError, ValueError, KeyError, TypeError):
        return None
    if not isinstance(skills, list) or type(years) not in (int, float) or not math.isfinite(years):
        return None
    profile = {name: _text(saved.get(name)) for name in TEXT_FIELDS}
    profile["skills"] = [skill for skill in skills if isinstance(skill, str)]
    profile["years"] = float(years)
    profile["country"] = _text(saved.get("country")) or "IN"
    profile["filters"] = read_filters(saved.get("filters"))
    return profile


def save_profile(profile: dict) -> None:
    FILE.parent.mkdir(parents=True, exist_ok=True)
    draft = FILE.with_suffix(".tmp")
    draft.write_text(json.dumps(profile, indent=2, ensure_ascii=False), encoding="utf-8")
    os.replace(draft, FILE)  # swaps in one step, so a crash never leaves half a file


def profile_lines(profile: dict) -> str:
    """How the AI is told who the user is. The caller still has to remove emails and phone numbers."""
    years = profile["years"]
    filters = filter_texts(profile.get("filters", {}))
    lines = [
        "My profile:",
        f"- Skills: {', '.join(profile['skills']) or 'none given'}",
        f"- Experience: {years:g} {'year' if years == 1 else 'years'}",
        f"- Target role: {profile.get('role') or 'not given'}",
        f"- Country: {profile['country']}",
    ]
    if profile.get("place"):
        lines.append(f"- Preferred place: {profile['place']}")
    lines.append(f"- Education: {profile.get('education') or 'not given'}")
    lines.append(f"- Languages: {profile.get('languages') or 'not given, but reads and writes English'}")
    if filters:
        lines.append(f"- Filters: {', '.join(filters)}. The tools already apply these, so search as usual. "
                     "Never close a job because of a filter. If few jobs are left, say in the summary that "
                     "fewer filters would show more.")
    return "\n".join(lines)

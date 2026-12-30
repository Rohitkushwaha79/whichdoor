"""The internet part: searches live job postings and reads web pages.

Two sources:
  Tavily    web search over company career pages, job sites and the wider web (needs a key in .env)
  Himalayas remote jobs, with the full text of each posting (no key)
"""

import asyncio
import html
import os
import re
import time
from datetime import datetime, timezone
from itertools import zip_longest
from pathlib import Path
from typing import Literal
from urllib.parse import urlsplit

import httpx2
from dotenv import load_dotenv
from fastmcp.exceptions import ToolError

import filters

HERE = Path(__file__).resolve().parent
load_dotenv(HERE / ".env")

Posted = Literal["day", "week", "month"]
DAYS = {"day": 1, "week": 7, "month": 30}
COUNTRIES = {"IN": "India", "US": "United States", "GB": "United Kingdom", "CA": "Canada",
             "DE": "Germany", "AU": "Australia", "SG": "Singapore", "AE": "United Arab Emirates"}

COMPANY_PAGES = ["greenhouse.io", "lever.co", "ashbyhq.com", "smartrecruiters.com", "workable.com", "recruitee.com"]
JOB_SITES = ["wellfound.com", "cutshort.io", "shine.com", "instahyre.com"]
NOT_READ = ["linkedin.com", "naukri.com", "indeed.com", "indeed.co.in", "glassdoor.com", "glassdoor.co.in", "internshala.com"]
# Pages here could not be read in the extension's tests, or are not job pages. Himalayas has its own search.
ALSO_SKIPPED = ["foundit.in", "apna.co", "aijobs.net", "simplyhired.co.in", "jooble.org", "jobaaj.com",
                "remoterocketship.com", "adzuna.in", "himalayas.app", "instagram.com", "facebook.com",
                "twitter.com", "youtube.com", "tiktok.com", "pinterest.com", "reddit.com", "telegram.org"]

MAX_RESULTS = 15
MAX_PER_SITE = 3  # so that one website does not fill the list
TEXT_LIMIT = 8000  # characters of one posting that the AI gets, to keep its bill small
TOP = 1500  # title, company and place are near the top of a page
REQUIREMENTS = re.compile(
    r"requirements|qualifications|what we(?:'|’)?re looking for|what we look for|what you(?:'|’)?ll (?:need|bring)|"
    r"must[- ]have|who you are|\byears?\b[^.\n]{0,30}\bexperience", re.I)
TYPE_NAMES = {"full-time": "Full Time", "part-time": "Part Time", "contract": "Contractor", "internship": "Intern"}
LEVEL_NAMES = {"entry": "Entry-level", "mid": "Mid-level", "senior": "Senior"}


class Problem(Exception):
    """A service failed. The message is written for the AI."""


def client() -> httpx2.AsyncClient:
    return httpx2.AsyncClient(timeout=20)


async def request(service: str, method: str, url: str, **options) -> dict:
    try:
        async with client() as http:
            response = await http.request(method, url, **options)
            response.raise_for_status()
            return response.json()
    except httpx2.HTTPStatusError as error:
        code = error.response.status_code
        if code in (401, 403):
            raise Problem(f"{service} did not accept the key. Ask the user to check it in .env.")
        if code in (429, 432, 433):
            raise Problem(f"{service}'s limit is used up. Tell the user to try again later.")
        raise Problem(f"{service} answered with error {code}. Try once more later.")
    except (httpx2.HTTPError, ValueError):
        raise Problem(f"{service} could not be reached. Try once more, then tell the user.")


async def tavily(endpoint: str, body: dict) -> list[dict]:
    key = os.getenv("TAVILY_API_KEY")
    if not key:
        raise Problem("Web search is off. Ask the user to add TAVILY_API_KEY to .env.")
    data = await request("Tavily", "POST", f"https://api.tavily.com/{endpoint}", json=body,
                         headers={"Authorization": f"Bearer {key}"})
    return data.get("results") or []


def on_site(url: str, domains: list[str]) -> bool:
    host = (urlsplit(url).hostname or "").lower()
    return any(host == domain or host.endswith("." + domain) for domain in domains)


def site_name(url: str) -> str:
    return (urlsplit(url).hostname or "").lower().removeprefix("www.")


def is_list(title: str, url: str) -> bool:
    """A page such as "1251 Data Analyst Jobs in India" has no requirements to check."""
    path = urlsplit(url).path
    if re.search(r"/(search|job-search|jobs-search|blog)(/|$)|-jobs(-in-[\w-]+)?/?$", path, re.I):
        return True
    if on_site(url, COMPANY_PAGES):  # /company is a list, /company/job is one job
        return len([part for part in path.split("/") if part]) < 2
    main = re.split(r"\s[|–—]\s", title)[0]
    return bool(re.search(r"\b(jobs|vacancies|openings)\b", main, re.I)) and "hiring" not in main.lower()


def short_title(title: str) -> str:
    """Without the website's own name, such as "Data Analyst - Shine.com"."""
    short = re.sub(r"^Job Application for\s+", "", title, flags=re.I)
    short = re.sub(r"\s+[|–—-]\s+(?:Wellfound|Shine\.com|SmartRecruiters|Cutshort|Instahyre|JobLeads(?:\.com)?|Jobs by Workable)\s*$",
                   "", short, flags=re.I).strip()
    return short or title.strip()


def company_of(title: str, url: str, role: str) -> str:
    """A guess from titles such as "Data Analyst at Acme", or from the link. Empty when unsure."""
    main = re.sub(r"^\W+", "", re.split(r"\s+[|•·]\s+", title)[0]).strip()
    found = (re.match(r"(.{2,40}?)\s+is\s+hiring\b", main, re.I)
             or re.search(r"\sat\s+([A-Z0-9][\w&.' ]{1,40}?)(?=\s+(?:in|for)\s|\s+[-–—]\s|\s*[,(:]|$)", main))
    guess = found.group(1).strip() if found else ""
    not_a_company = r"(?:a|an|the|we|our|your|top|best|leading|various|multiple|urgent|mnc|startups?|compan(?:y|ies)|jobs?|\d+)\b"
    if guess and not re.match(not_a_company, guess, re.I) and guess.lower() not in re.split(r"\W+", role.lower()):
        return guess
    if re.fullmatch(r"jobs\.(lever\.co|ashbyhq\.com|smartrecruiters\.com)|(job-)?boards\.greenhouse\.io|apply\.workable\.com", site_name(url)):
        name = re.sub(r"(%20|[-_])+", " ", (urlsplit(url).path.split("/") + [""])[1]).strip()
        if len(name) > 1 and name.lower() not in ("embed", "j"):
            return name[0].upper() + name[1:]
    return ""


def plain_text(markup: str) -> str:
    text = re.sub(r"<(br|/p|/li|/h\d|/div)[^>]*>", "\n", markup, flags=re.I)
    text = html.unescape(re.sub(r"<[^>]+>", "", text))
    return re.sub(r"\n\s*\n+", "\n\n", text).strip()


def from_markdown(text: str) -> str:
    """Tavily returns Markdown. Its marks would end up inside quotes, so they are removed."""
    text = re.sub(r"!\[[^\]\n]*\]\([^)\n]*\)", "", text)
    text = re.sub(r"\[([^\]\n]*)\]\([^)\n]*\)", r"\1", text)
    text = re.sub(r"^[^\S\n]{0,3}#{1,6}[^\S\n]+", "", text, flags=re.M)
    text = re.sub(r"^([^\S\n]*)[*+][^\S\n]+", r"\1- ", text, flags=re.M)
    text = re.sub(r"\\([\\`*_{}\[\]()#+.!-])", r"\1", text.replace("**", "").replace("__", ""))
    return text.strip()


async def search_web(role: str, place: str, posted: Posted, wanted: dict) -> list[dict]:
    query = filters.with_filter_words(f"{role} job {place}", wanted)

    async def search(domains: dict) -> list[dict]:
        return await tavily("search", {"query": query, "max_results": 15, "time_range": posted, **domains})

    # A general search returns mostly lists of jobs, so company pages and job sites are searched separately.
    results = await asyncio.gather(search({"include_domains": COMPANY_PAGES}), search({"include_domains": JOB_SITES}),
                                   search({"exclude_domains": NOT_READ + ALSO_SKIPPED}), return_exceptions=True)
    lists = [result for result in results if isinstance(result, list)]
    failed = [result for result in results if isinstance(result, BaseException)]
    if failed and not any(lists):
        raise failed[0]
    found, per_site, seen = [], {}, set()
    # Taken in turn, so that each kind of website gets a place.
    for item in (item for group in zip_longest(*lists) for item in group if item):
        title, url = item.get("title", ""), re.sub(r"/(apply|application)/?$", "", item.get("url", ""))
        site = site_name(url)
        if (not title or not url.startswith("https://") or url in seen or on_site(url, NOT_READ + ALSO_SKIPPED)
                or is_list(title, url) or per_site.get(site, 0) >= MAX_PER_SITE):
            continue
        seen.add(url)
        per_site[site] = per_site.get(site, 0) + 1
        found.append({"title": short_title(title), "company": company_of(title, url, role), "location": "", "url": url,
                      "source": "web", "snippet": " ".join(item.get("content", "").split())[:240]})
    return found


def remote_location(countries: list[str], country: str) -> str:
    if not countries:
        return "Remote, worldwide"
    if len(countries) <= 5:
        return f"Remote: {', '.join(countries)}"
    own = COUNTRIES.get(country)
    first = own if own in countries else countries[0]
    return f"Remote: {first} and {len(countries) - 1} other countries"


def remote_pay(job: dict) -> str:
    amounts = list(dict.fromkeys(amount for amount in (job.get("minSalary"), job.get("maxSalary")) if amount))
    if not amounts or not job.get("currency"):  # a number without a currency could mislead
        return ""
    period = {"annual": "per year", "monthly": "per month", "weekly": "per week", "daily": "per day", "hourly": "per hour"}
    return " ".join(filter(None, [job["currency"], " to ".join(f"{amount:,}" for amount in amounts),
                                  period.get(job.get("salaryPeriod") or "")]))


async def search_remote(role: str, country: str, posted: Posted, wanted: dict) -> list[dict]:
    params = {"q": role, "country": country}
    if wanted.get("level"):
        params["seniority"] = LEVEL_NAMES[wanted["level"]]
    if wanted.get("type"):
        params["employment_type"] = TYPE_NAMES[wanted["type"]]
    if posted != "month":
        params["sort"] = "recent"
    oldest = time.time() - DAYS[posted] * 86400
    found = []
    for page in range(1, 4 if wanted.get("posted") else 2):  # with your date filter, look further for recent ones
        data = await request("Himalayas", "GET", "https://himalayas.app/jobs/api/search",
                             params=params if page == 1 else {**params, "page": page})
        jobs = data.get("jobs") or []
        recent = [job for job in jobs if (job.get("pubDate") or 0) >= oldest]
        found += [remote_job(job, country) for job in recent]
        # Sorted by date, one job that is too old means that all later ones are too.
        if not jobs or len(found) >= MAX_RESULTS or ("sort" in params and len(recent) < len(jobs)):
            break
    return found[:8]


def remote_job(job: dict, country: str) -> dict:
    published = job.get("pubDate") or 0
    return {
        "title": job["title"].strip(), "company": job["companyName"].strip(), "url": job["applicationLink"],
        "location": remote_location(job.get("locationRestrictions") or [], country), "source": "himalayas",
        # The date changes whenever a job is edited, so calling it "posted" would be wrong.
        "date": {"value": datetime.fromtimestamp(published, timezone.utc).isoformat(), "kind": "updated"},
        "pay": remote_pay(job), "type": filters.job_type_of(job.get("employmentType")),
        "snippet": plain_text(job.get("excerpt") or "")[:240], "text": plain_text(job.get("description") or "") or None,
    }


def shorten(text: str) -> str:
    """Cuts a long page so that the requirements stay in: the top, then the part where they start."""
    if len(text) <= TEXT_LIMIT:
        return text
    found = REQUIREMENTS.search(text, TOP)
    if not found or found.start() < TEXT_LIMIT - 3000:  # a plain cut already includes them
        return text[:TEXT_LIMIT]
    start = found.start() - 500
    return text[:TOP] + "\n[...]\n" + text[start : start + TEXT_LIMIT - TOP]


async def search(role: str, country: str, city: str, posted: Posted, wanted: dict | None = None) -> tuple[list, list]:
    """Returns the jobs found, and what went wrong with a source when the other still answered."""
    wanted = wanted or {}
    role, country, city = role.strip(), country.strip().upper(), city.strip()
    if not role:
        raise ToolError("Give a role to search for, such as 'data analyst'.")
    if not re.fullmatch(r"[A-Z]{2}", country):
        raise ToolError(f"'{country}' is not a country code. Use two letters, such as IN or US.")
    place = f"{city} {COUNTRIES.get(country, country)}".strip()

    searches = [search_web(role, place, posted, wanted)]
    if wanted.get("workplace") != "office":  # Himalayas lists remote jobs only
        searches.append(search_remote(role, country, posted, wanted))
    lists, problems = [], []
    for result in await asyncio.gather(*searches, return_exceptions=True):
        if isinstance(result, Problem):
            problems.append(str(result))
        elif isinstance(result, BaseException):
            raise result
        else:
            lists.append(result)

    jobs = [job for group in zip_longest(*lists) for job in group if job]
    if not jobs:
        advice = "Try a shorter, more common title, or posted='month'."
        raise ToolError(" ".join([f"No jobs found for '{role}'.", *problems, advice]))
    return jobs, problems


async def extract(url: str) -> str:
    """The text of one web page, or an empty string when it cannot be read."""
    if on_site(url, NOT_READ):
        raise ToolError("This website does not allow automatic reading. Ask the user to paste the job's text.")
    try:
        results = await tavily("extract", {"urls": [url]})
    except Problem as problem:
        raise ToolError(str(problem))
    return from_markdown(results[0].get("raw_content") or "") if results else ""

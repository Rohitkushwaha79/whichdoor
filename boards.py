"""Company job boards: Greenhouse, Lever, Ashby and SmartRecruiters.

A company publishes its own openings on one of these, and all four answer without a key. So a job
found here is official, and code (never the AI) can tell whether a repost of it is real.
"""

import asyncio
import html
import re
import unicodedata
from datetime import datetime, timezone
from urllib.parse import urlsplit

import httpx2

import internet
from places import country_name, is_in_country, names_country
from registry import url_key

SEARCH_SECONDS = 12  # shorter than a tool may run, so one slow system cannot cost us a board that was found
MAX_PAGES = 5  # of 100 jobs: reading all of a very large employer would take too long
SECTIONS = ["companyDescription", "jobDescription", "qualifications", "additionalInformation"]  # SmartRecruiters
MAX_OTHER_TITLES = 10


class BoardError(Exception):
    """A job board system failed. The message is written for the AI."""


def client() -> httpx2.AsyncClient:
    return httpx2.AsyncClient(timeout=7, follow_redirects=True)


async def get_json(url: str):
    """The reply as data, or None when there is nothing at this address."""
    host = urlsplit(url).hostname
    for attempt in (1, 2):
        try:
            async with client() as http:
                response = await http.get(url)
            if response.status_code == 404:
                return None
            if response.status_code == 429:
                raise BoardError(f"{host} is receiving too many requests. Wait a minute, or use another job.")
            response.raise_for_status()
            return response.json()
        except httpx2.TimeoutException:
            if attempt == 2:  # some job boards are slow once and quick the next time
                raise BoardError(f"{host} did not answer in time. Try once more later, or use another job.")
        except httpx2.HTTPStatusError as error:
            raise BoardError(f"{host} answered with error {error.response.status_code}. Try once more later.")
        except (httpx2.HTTPError, ValueError):
            raise BoardError(f"{host} could not be reached. Try once more, then tell the user.")


# ---------- Text and small values ----------

def tidy(text: str) -> str:
    text = re.sub(r"[\u200b\u2060\ufeff\u00ad]", "", text).replace("\r", "")
    text = re.sub(r"[^\S\n]+", " ", text)
    text = re.sub(r" ?\n ?", "\n", text)
    return re.sub(r"\n{3,}", "\n\n", text).strip()


def html_text(markup: str) -> str:
    """Like internet.plain_text, but list items keep their dash, so requirements stay one to a line."""
    markup = re.sub(r"<(script|style)\b.*?</\1\s*>", "", markup, flags=re.I | re.S)
    markup = re.sub(r"\s+", " ", markup)  # line breaks in HTML source mean nothing, only tags break lines
    markup = re.sub(r"<li\b[^>]*>(\s*<p\b[^>]*>)?", "\n- ", markup, flags=re.I)
    markup = re.sub(r"</?(ul|ol)\b[^>]*>", "\n", markup, flags=re.I)
    text = tidy(internet.plain_text(markup))
    return re.sub(r"(?m)^(- .*)\n\n(?=- )", r"\1\n", text)  # no empty line between two list items


def https_url(url: str | None) -> str | None:
    """Only an https link is ever shown as something to click."""
    parts = urlsplit(url or "")
    return url if parts.scheme == "https" and parts.netloc else None


def iso_date(value: str | int | None, kind: str) -> dict | None:
    """Takes an ISO date, or milliseconds as Lever gives them."""
    try:
        if isinstance(value, (int, float)):
            when = datetime.fromtimestamp(value / 1000, timezone.utc)
        else:
            when = datetime.fromisoformat(value or "")
            when = when if when.tzinfo else when.replace(tzinfo=timezone.utc)
    except (ValueError, TypeError, OverflowError, OSError):
        return None
    return {"value": when.astimezone(timezone.utc).isoformat(), "kind": kind}


def job_type(label: str | None) -> str | None:
    from filters import job_type_of

    return job_type_of(label)


def join_locations(locations: list) -> str:
    return "; ".join(dict.fromkeys(place.strip() for place in locations if place and place.strip()))


def join_parts(*parts: str | None) -> str:
    return ", ".join(part for part in parts if part)


def with_remote(location: str, remote: bool | None) -> str:
    if not remote or "remote" in location.lower():
        return location
    return f"Remote, {location}" if location else "Remote"


def source_job(source: str, ref: str, title: str, company: str, location: str, url: str, date: dict | None,
               pay: str = "", type: str | None = None, text: str | None = None) -> dict:
    return {"title": title.strip(), "company": company, "location": location, "url": url, "source": source,
            "date": date, "pay": pay, "type": type, "snippet": "", "text": text, "ref": ref}


def make_board(source: str, company: str, url: str, jobs: list) -> dict:
    return {"company": company, "url": url, "source": source, "jobs": jobs, "guessed": False}


# ---------- Greenhouse ----------
# Each system has a "load" (the whole board, or None) and a "read" (the text of one job).
# `company` is only a fallback name for systems that do not say it. A job's "ref" is "slug/id".

async def load_greenhouse(slug: str, company: str) -> dict | None:
    data = await get_json(f"https://boards-api.greenhouse.io/v1/boards/{slug}/jobs")
    if data is None:
        return None
    jobs = data["jobs"]
    fallback = f"https://job-boards.greenhouse.io/{slug}"
    found = []
    for job in jobs:
        found.append(source_job(
            "greenhouse", f"{slug}/{job['id']}", job["title"], (job.get("company_name") or "").strip() or company,
            ((job.get("location") or {}).get("name") or "").strip(),
            https_url(job.get("absolute_url")) or f"{fallback}/jobs/{job['id']}",
            iso_date(job.get("first_published"), "posted") or iso_date(job.get("updated_at"), "updated"),
        ))
    # European boards live on another host, which only the job links reveal.
    first = https_url(jobs[0].get("absolute_url")) if jobs else None
    host = urlsplit(first).netloc if first else ""
    url = f"https://{host}/{slug}" if host.endswith(".greenhouse.io") else fallback
    return make_board("greenhouse", found[0]["company"] if found else company, url, found)


async def read_greenhouse(slug: str, job_id: str) -> str | None:
    data = await get_json(f"https://boards-api.greenhouse.io/v1/boards/{slug}/jobs/{job_id}")
    # The HTML itself arrives escaped ("&lt;p&gt;"), so it is decoded once before it can be read as HTML.
    return None if data is None else html_text(html.unescape(data.get("content") or ""))


# ---------- Lever ----------

def lever_text(job: dict) -> str:
    """The requirements usually sit in "lists", not in the description."""
    lists = [f"{html_text(part['text'])}\n{html_text(part['content'])}" for part in job.get("lists") or []]
    parts = [job.get("descriptionPlain"), *lists, job.get("additionalPlain")]
    return tidy("\n\n".join(part for part in parts if part))


def lever_location(job: dict) -> str:
    categories = job.get("categories") or {}
    everywhere = join_locations([categories.get("location"), *(categories.get("allLocations") or [])])
    country = job.get("country")
    # "Remote" alone would look open to everyone, so the country Lever gives is added.
    if country and not names_country(everywhere, country):
        return join_parts(everywhere, country_name(country))
    return everywhere


def lever_pay(salary: dict | None) -> str:
    salary = salary or {}
    low, high, currency = salary.get("min"), salary.get("max"), salary.get("currency")
    if not currency or not (low or high):
        return ""
    amounts = " to ".join(dict.fromkeys(f"{amount:,}" for amount in (low, high) if amount))
    interval = re.sub(r"-(salary|wage)$", "", salary.get("interval") or "").replace("-", " ")
    return f"{currency} {amounts} {interval}".strip()


async def load_lever(slug: str, company: str) -> dict | None:
    data = await get_json(f"https://api.lever.co/v0/postings/{slug}?mode=json")
    if data is None:
        return None
    found = [source_job(
        "lever", f"{slug}/{job['id']}", job["text"], company, lever_location(job),
        https_url(job.get("hostedUrl")) or f"https://jobs.lever.co/{slug}/{job['id']}",
        iso_date(job.get("createdAt"), "posted"), pay=lever_pay(job.get("salaryRange")),
        type=job_type((job.get("categories") or {}).get("commitment")), text=lever_text(job),
    ) for job in data]
    return make_board("lever", company, f"https://jobs.lever.co/{slug}", found)


async def read_lever(slug: str, job_id: str) -> str | None:
    data = await get_json(f"https://api.lever.co/v0/postings/{slug}/{job_id}?mode=json")
    return None if data is None else lever_text(data)


# ---------- Ashby ----------

def ashby_url(slug: str) -> str:
    return f"https://api.ashbyhq.com/posting-api/job-board/{slug}?includeCompensation=true"


def ashby_text(job: dict) -> str:
    """The plain version puts headings in capitals, so the HTML gives more natural text."""
    return html_text(job.get("descriptionHtml") or "") or tidy(job.get("descriptionPlain") or "")


def ashby_location(job: dict) -> str:
    others = [other.get("location") for other in job.get("secondaryLocations") or []]
    everywhere = join_locations([job.get("location"), *others])
    country = ((job.get("address") or {}).get("postalAddress") or {}).get("addressCountry")
    if country and country.lower() not in everywhere.lower():
        everywhere = join_parts(everywhere, country)
    return with_remote(everywhere, job.get("isRemote"))


async def load_ashby(slug: str, company: str) -> dict | None:
    data = await get_json(ashby_url(slug))
    if data is None:
        return None
    found = []
    for job in data["jobs"]:
        if job.get("isListed") is False:
            continue
        shown = job.get("shouldDisplayCompensationOnJobPostings") is not False
        pay = (job.get("compensation") or {}).get("compensationTierSummary") if shown else ""
        found.append(source_job(
            "ashby", f"{slug}/{job['id']}", job["title"], company, ashby_location(job),
            https_url(job.get("jobUrl")) or f"https://jobs.ashbyhq.com/{slug}/{job['id']}",
            iso_date(job.get("publishedAt"), "posted"), pay=pay or "", type=job_type(job.get("employmentType")),
            text=ashby_text(job),
        ))
    return make_board("ashby", company, f"https://jobs.ashbyhq.com/{slug}", found)


async def read_ashby(slug: str, job_id: str) -> str | None:
    """Ashby has no address for a single job, so the board is loaded again."""
    data = await get_json(ashby_url(slug))
    for job in (data or {}).get("jobs") or []:
        if job.get("id") == job_id:
            return ashby_text(job)
    return None


# ---------- SmartRecruiters ----------

async def load_smartrecruiters(slug: str, company: str) -> dict | None:
    address = f"https://api.smartrecruiters.com/v1/companies/{slug}/postings?limit=100"
    first = await get_json(address)
    # An unknown company gets a normal reply with no jobs, so an empty list means there is no board.
    if not first or not first["content"]:
        return None
    pages = min(-(-first["totalFound"] // 100), MAX_PAGES)  # rounded up
    rest = await asyncio.gather(*(get_json(f"{address}&offset={page * 100}") for page in range(1, pages)))
    jobs = [job for page in [first, *rest] if page for job in page["content"]]

    found = []
    for job in jobs:
        owner = job.get("company") or {}
        where = job.get("location") or {}
        country = country_name((where.get("country") or "").upper())
        location = where.get("fullLocation") or join_parts(where.get("city"), country)
        found.append(source_job(
            "smartrecruiters", f"{slug}/{job['id']}", job["name"], (owner.get("name") or "").strip() or company,
            with_remote(location, where.get("remote")),
            f"https://jobs.smartrecruiters.com/{owner.get('identifier') or slug}/{job['id']}",
            iso_date(job.get("releasedDate"), "posted"),
            type=job_type((job.get("typeOfEmployment") or {}).get("label")),
        ))
    owner = (jobs[0].get("company") or {}).get("identifier") or slug
    return make_board("smartrecruiters", found[0]["company"], f"https://careers.smartrecruiters.com/{owner}", found)


async def read_smartrecruiters(slug: str, job_id: str) -> str | None:
    data = await get_json(f"https://api.smartrecruiters.com/v1/companies/{slug}/postings/{job_id}")
    if data is None:
        return None
    sections = (data.get("jobAd") or {}).get("sections") or {}
    parts = [sections.get(name) or {} for name in SECTIONS]
    texts = [f"{part.get('title') or ''}\n{html_text(part['text'])}".strip() for part in parts if part.get("text")]
    return "\n\n".join(texts)


# ---------- Finding a board ----------

SYSTEMS = {
    "greenhouse": (load_greenhouse, read_greenhouse),
    "lever": (load_lever, read_lever),
    "ashby": (load_ashby, read_ashby),
    "smartrecruiters": (load_smartrecruiters, read_smartrecruiters),
}
NO_OWN_NAME = {"lever", "ashby"}  # they repeat whatever name they are given

LEGAL_ENDING = r"\s+(?:private|pvt|limited|ltd|inc|incorporated|llc|llp|corp|corporation|plc|gmbh)$"
COMMON_ENDING = r"\s+(?:technologies|technology|software|solutions|india|ai)$"


def plain_letters(text: str) -> str:
    """Lower case and without accents."""
    return "".join(c for c in unicodedata.normalize("NFKD", text) if not unicodedata.combining(c)).lower()


def remove_endings(name: str, ending: str) -> str:
    while re.search(ending, name):
        name = re.sub(ending, "", name)
    return name


def slugs_for(company: str) -> list[tuple[str, bool]]:
    """ "Pine Labs Pvt Ltd" gives "pinelabs" and "pine-labs". Each slug says whether it is the whole name."""
    plain = re.sub(r"['’]", "", plain_letters(company))
    plain = re.sub(r"\(.*?\)", " ", plain)
    plain = re.sub(r"\.(?:com|in|io|co|ai|org|net)\b", " ", plain)
    plain = re.sub(r"[^a-z0-9]+", " ", plain).strip()
    full = remove_endings(plain, LEGAL_ENDING)
    short = remove_endings(full, COMMON_ENDING)

    slugs = {}
    for name in (full, short):
        for slug in (name.replace(" ", ""), name.replace(" ", "-")):
            if slug:
                slugs.setdefault(slug, name == full)
    return list(slugs.items())


async def load_board(source: str, slug: str, name: str) -> dict | None:
    try:
        return await SYSTEMS[source][0](slug, name)
    except (KeyError, TypeError, AttributeError):
        raise BoardError(f"{source} sent a reply that could not be read. Try another company.")


async def find_board(company: str) -> dict | None:
    """Tries likely addresses on every system at once. None when the company has no public board on any."""
    tries = {}  # task -> (source, whether the slug is the whole name)
    for slug, exact in slugs_for(company):
        for source in SYSTEMS:
            # A shortened guess must not carry the full name, or Lever and Ashby would repeat it back.
            task = asyncio.create_task(load_board(source, slug, company.strip() if exact else slug))
            tries[task] = (source, exact)
    if not tries:
        return None
    try:
        await asyncio.wait(tries, timeout=SEARCH_SECONDS)
    finally:
        for task in tries:
            task.cancel()  # the slow ones, or all of them when the user presses Stop

    found, problems = [], []
    for task, (source, exact) in tries.items():
        if not task.done() or task.cancelled():
            problems.append(f"{source} did not answer within {SEARCH_SECONDS} seconds.")
        elif isinstance(task.exception(), BoardError):
            problems.append(str(task.exception()))
        elif task.exception():
            raise task.exception()
        elif board := task.result():
            board["guessed"] = not exact and source in NO_OWN_NAME
            found.append((bool(board["jobs"]), exact, len(board["jobs"]), board))

    if found:  # a board with jobs, then the whole name, then the most jobs
        return max(found, key=lambda entry: entry[:3])[3]
    if problems:  # "no board" would be a false claim when some systems never answered
        reasons = " ".join(dict.fromkeys(problems))
        raise BoardError(f"Some job board systems could not be checked. {reasons}")
    return None


async def read_posting(job: dict) -> str:
    """The full text of a job from a board."""
    if job.get("text"):  # Lever and Ashby send it with the list
        return job["text"]
    parts = (job.get("ref") or "").split("/")
    if job.get("source") not in SYSTEMS or len(parts) != 2 or not all(re.fullmatch(r"[\w-]+", part) for part in parts):
        raise BoardError("There is no way to open the text of this job. Choose another job.")
    try:
        text = await SYSTEMS[job["source"]][1](*parts)
    except (KeyError, TypeError, AttributeError):
        raise BoardError("The job board sent a reply that could not be read. Choose another job.")
    if text is None:
        raise BoardError("This job is no longer on the company's board. Choose another job.")
    if not text:
        raise BoardError("This posting has no text. Choose another job.")
    return text


# ---------- Listing a board ----------

SAME_WORD = {"sr": "senior", "jr": "junior", "mgr": "manager", "i": "1", "ii": "2", "iii": "3", "iv": "4",
             "bangalore": "bengaluru", "gurgaon": "gurugram", "bombay": "mumbai"}


def words(text: str) -> list[str]:
    """Words without accents, punctuation or "(m/f/d)". Keeps the signs in C++ and C#."""
    plain = re.sub(r"\b[mfwdx](?:\s*/\s*[mfwdx])+\b", " ", plain_letters(text))
    return [SAME_WORD.get(word, word) for word in re.findall(r"(?:[^\W_]|[+#])+", plain)]


def title_has(title: str, wanted: str) -> bool:
    """Every wanted word must start a word of the title, so "analyst" finds "Analysts" but "ML" not "HTML"."""
    title_words = words(title)
    return all(any(word.startswith(part) for word in title_words) for part in words(wanted))


def shorten(text: str, limit: int) -> str:
    return text if len(text) <= limit else text[: limit - 1].rstrip() + "…"


def pick_jobs(board: dict, title_filter: str | None, profile: dict, limit: int = 15) -> tuple[list, dict]:
    """The best jobs for the user, with counts and a note that tells the AI what was left out and why."""
    from filters import filter_mismatch, filter_texts

    country, filters = profile.get("country") or "IN", profile.get("filters") or {}
    in_country = [job for job in board["jobs"] if is_in_country(job["location"], country)]
    local = [job for job in in_country if not filter_mismatch(job, filters)]
    fitting = [job for job in local if title_has(job["title"], title_filter)] if title_filter else local
    role = words(profile.get("role") or "")
    best = sorted(fitting, key=lambda job: sum(title_has(job["title"], word) for word in role), reverse=True)[:limit]
    left_out = len(in_country) - len(local)

    note = ""
    if not board["jobs"]:
        note = "This company has a job board, but no open jobs on it. Try another company."
    elif not in_country:
        note = (f"None of these jobs are in {country_name(country)} or open to people there. "
                f"{len(board['jobs'])} exist elsewhere. Try another company.")
    elif not local:
        note = (f"{left_out} open jobs in the user's country do not match the user's filters: "
                f"{', '.join(filter_texts(filters))}. Tell the user that they can remove a filter.")
    elif not fitting:
        titles = dict.fromkeys(shorten(re.sub(r"(https?://|www\.)\S+", "", job["title"]).strip(), 100) for job in local)
        others = "; ".join(list(titles)[:MAX_OTHER_TITLES])
        note = (f"No title contains '{title_filter}'. Titles that do exist: {others}. "
                "Use another title_filter, or leave it out.")
    elif len(fitting) > limit:
        note = f"Showing {limit} of {len(fitting)} jobs. Use title_filter to narrow them down."

    info = {"open_jobs": len(board["jobs"]), "in_user_country": len(in_country), "left_out": left_out, "note": note}
    return best, info


# ---------- Confirming a repost: decided by code, never by the AI ----------

LEGAL_WORDS = {"inc", "ltd", "limited", "pvt", "private", "llc", "llp", "gmbh", "corp", "corporation"}
# Words that sites add around a job title. "Senior", "II" or "Intern" are not here: they make it another job.
SMALL_WORDS = {"a", "an", "the", "at", "in", "for", "of", "and", "is", "hiring", "job", "jobs", "opening", "openings",
               "vacancy", "careers", "urgent", "apply", "now", "role", "position", "remote", "hybrid", "onsite"}
SMALL_PHRASES = [phrase.split() for phrase in
                 ("job application for", "work from home", "full time", "on site", "all genders")]
NOT_A_PLACE = {"remote", "hybrid", "onsite", "office", "anywhere", "worldwide", "wfh"}
SAME_PLACE = {"in": "india", "us": "united states", "usa": "united states", "uk": "united kingdom"}


def website_name(url: str) -> str:
    return (urlsplit(url).hostname or "").removeprefix("www.")


def states_company(repost: dict) -> bool:
    """Some web results give the website, such as LinkedIn, as the company. That says nothing about the employer."""
    stated = "".join(words(repost["company"]))
    return stated != "" and stated not in website_name(repost["url"]).split(".")


def starts_with_name(longer: list[str], name: list[str]) -> bool:
    """ "Acme Pay" and "AcmePay Technologies" are one company. "Meta" and "Metabase" are not."""
    return any("".join(longer[: end + 1]) == "".join(name) for end in range(len(longer)))


def is_other_company(repost: dict, board: dict) -> bool:
    stated, actual = words(repost["company"]), words(board["company"])
    return not actual or not (starts_with_name(stated, actual) or starts_with_name(actual, stated))


def mentions_company(repost: dict, board: dict) -> bool:
    """A matching title alone proves nothing: every company has a "Data Analyst"."""
    name = [word for word in words(board["company"]) if word not in LEGAL_WORDS]
    if not name:
        return False
    link = urlsplit(repost["url"])
    for part in (repost["title"], repost.get("snippet"), repost.get("text"), link.hostname, link.path):
        found = words(part or "")
        if any(starts_with_name(found[start : start + len(name) + 2], name) for start in range(len(found))):
            return True
    return False


def places_in(location: str, country: str) -> list[str]:
    """The named places. The country is left out when something more exact is known."""
    named = []
    for part in re.split(r"[,;/|()]|\s[-–—]\s|\s(?:or|and)\s", location, flags=re.I):
        place = " ".join(word for word in words(part) if word not in NOT_A_PLACE)
        if place:
            named.append(SAME_PLACE.get(place, place))
    return [place for place in named if place != country] or named


def places_agree(first: str, second: str, country: str) -> bool:
    if not first.strip() or not second.strip():
        return True
    one, two = places_in(first, country), places_in(second, country)
    if not one or not two:  # one of them only says how the work is done
        remote = r"\b(remote|anywhere|worldwide|wfh|work from home)\b"
        return bool(re.search(remote, first, re.I)) == bool(re.search(remote, second, re.I))
    if one[0] == country or two[0] == country:
        return True
    return one[0] in two or two[0] in one


def without_phrase(found: list[str], phrase: list[str]) -> list[str]:
    """Removes a phrase only where its words stand together, so "New York" does not remove "New" from a title."""
    kept, at = [], 0
    while at < len(found):
        if phrase and found[at : at + len(phrase)] == phrase:
            at += len(phrase)
        else:
            kept.append(found[at])
            at += 1
    return kept


def is_same_title(repost: dict, official: dict, board: dict, country: str) -> bool:
    """Compares only the words that say what the job is, in any order."""
    website = website_name(repost["url"])
    names = [repost["company"], board["company"], official["company"], country, website,
             website.split(".")[-2] if "." in website else ""]
    names += places_in(repost["location"], country) + places_in(official["location"], country)
    extras = sorted(SMALL_PHRASES + [words(name) for name in names], key=len, reverse=True)

    def key(title: str) -> set[str]:
        found = words(title)
        for extra in extras:
            found = without_phrase(found, extra)
        return {word for word in found if word not in SMALL_WORDS and not re.fullmatch(r"[a-z]{0,3}\d{5,}", word)}

    return bool(key(repost["title"])) and key(repost["title"]) == key(official["title"])


def list_places(jobs: list) -> str:
    return "; ".join(list(dict.fromkeys(shorten(job["location"], 60) or "an unknown place" for job in jobs))[:5])


def confirm_repost(repost: dict, board: dict, country: str) -> tuple[str, str, dict | None]:
    """Looks for a repost on the company's own board. Returns "confirmed" or "not_found", why, and the official job."""
    name, trust = repost.get("id") or "The job", repost.get("trust") or "unconfirmed"

    def not_found(why: str) -> tuple[str, str, None]:
        return "not_found", f"{why}, so {name} stays {trust}.", None

    def confirmed(job: dict) -> tuple[str, str, dict]:
        official = {**job, "company": job["company"] or board["company"] or repost["company"],
                    "location": job["location"] or repost["location"]}
        return "confirmed", f"{name} is on the company's own board.", official

    if repost.get("source") == "pasted":
        why = "The user pasted it, with no title or company to compare (judge it with read_job and check_door)"
        return not_found(why)
    if trust != "unconfirmed":
        return "confirmed", f"{name} already comes from the company's own board.", None
    if board.get("guessed"):
        return not_found("This board was found through a shortened name and might belong to another company")
    for job in board["jobs"]:
        if repost["url"] and url_key(job["url"]) == url_key(repost["url"]):
            return confirmed(job)

    if not states_company(repost):
        if not mentions_company(repost, board):
            return not_found("It does not say which company it is for, "
                             f"and nothing in it mentions '{board['company']}'")
    elif is_other_company(repost, board):
        return not_found(f"It names the company '{repost['company']}', but this board belongs to '{board['company']}'")

    home = country_name(country).lower()
    same_title = [job for job in board["jobs"] if is_same_title(repost, job, board, home)]
    if not same_title:
        return not_found(f"No open job on this board has the title '{repost['title']}'")
    same_place = [job for job in same_title if places_agree(repost["location"], job["location"], home)]
    if not same_place:
        return not_found(f"The board has this title, but in {list_places(same_title)}, not {repost['location']}")

    local = [job for job in same_place if is_in_country(job["location"], country)]
    if not local and not repost["location"].strip():
        return not_found(f"The board has this title only in {list_places(same_place)}, outside the user's country, "
                         "and the repost gives no location")
    candidates = local or same_place
    # Picking one of several cities would be a guess, and a wrong one links the user to another job.
    if any(places_in(job["location"], home) != places_in(candidates[0]["location"], home) for job in candidates):
        return not_found(f"The board has this title in several places ({list_places(candidates)}) and the repost does "
                         "not say which (use the board's own job instead)")
    return confirmed(candidates[0])

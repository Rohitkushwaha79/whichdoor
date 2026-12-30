"""Turns the saved data of a search into what the page shows. No web server and no AI here."""

import json
import re
from datetime import datetime
from pathlib import Path
from urllib.parse import urlsplit

import doors
import redact
import runs

TRUST = {"official": "Official board", "confirmed": "Confirmed on company's board",
         "unconfirmed": "Couldn't confirm with the company"}
BLOCKERS = {"experience": "Experience", "skill": "Skill", "degree": "Degree", "location": "Location",
            "language": "Language", "other": "Other"}
PER_PAGE = 4  # jobs on one page
DOORS = ("all", "open", "closed", "unsure")  # what the job list can be narrowed to
HEADINGS = {"would-open": "Would open", "open": "Open to you", "almost": "Almost open",
            "closed": "Closed for now", "unsure": "Not sure"}


def safe(text) -> str:
    """Prefab runs what it finds between {{ and }}. Text from the web is broken up so that it cannot."""
    return str(text or "").replace("{{", "{ {")


def count(n: int, one: str) -> str:
    return f"{n} {one}{'' if n == 1 else 's'}"


def plain_text(markdown: str) -> str:
    """Removes the Markdown marks that models add, because the page shows plain text."""
    text = re.sub(r"^#{1,6}\s+", "", markdown, flags=re.M)
    text = re.sub(r"^\s*[*-]\s+", "• ", text, flags=re.M)
    text = re.sub(r"\*\*(.+?)\*\*", r"\1", text)
    return re.sub(r"\n\s*\n", "\n", re.sub(r"`([^`\n]+)`", r"\1", text)).strip()


def parsed(text: str) -> dict:
    """A tool result as data. Error messages are plain text."""
    try:
        value = json.loads(text)
    except (ValueError, TypeError):
        return {}
    return value if isinstance(value, dict) else {}


# ---------- Cards ----------


def date_text(date: dict | None) -> str:
    try:
        then = datetime.fromisoformat(date["value"].replace("Z", "+00:00")).timestamp()
    except (TypeError, KeyError, ValueError):
        return ""
    days = int((datetime.now().timestamp() - then) // 86400)
    ago = "today" if days <= 0 else "yesterday" if days == 1 else f"{days} days ago" if days < 60 else f"{round(days / 30.4)} months ago"
    return f"{'Posted' if date['kind'] == 'posted' else 'Updated'} {ago}"


def source_text(job: dict) -> str:
    if job["source"] == "pasted":
        return ""
    if job["source"] == "himalayas":
        return "via Himalayas"  # Himalayas asks for this wherever its jobs are shown
    return "via " + (urlsplit(job["url"]).hostname or "").removeprefix("www.")


def what_if(steps: list[dict]) -> dict:
    """What the latest "what if" count said would open. It comes from the tool, never from the AI's words."""
    for step in reversed(steps):
        found = parsed(step.get("result")).get("what_if") if step["tool"] == "count_doors" and step.get("ok") else None
        if found:
            return {"skills": step["input"].get("what_if_skills") or [], "opens": {job["id"] for job in found["newly_opened"]}}
    return {"skills": [], "opens": set()}


def cards(jobs: list[dict], all_doors: list[dict], would: dict) -> list[dict]:
    by_id = {job["id"]: job for job in jobs}
    groups = {name: [] for name in HEADINGS}
    for door in all_doors:
        job = by_id.get(door["job_id"])
        if not job:
            continue
        away = doors.missing_skills(door)
        look = "would-open" if job["id"] in would["opens"] else "almost" if away else door["verdict"]
        lines = lambda items: [{"label": BLOCKERS.get(item["type"], "Other"), "needs": safe(item["needs"]),
                                "quote": safe(item["quote"])} for item in items]
        met = door.get("met") or []
        total = len(met) + len(door["blockers"])
        word = {"open": "Open", "closed": "Closed", "unsure": "Not sure"}[door["verdict"]]
        if look == "would-open":
            word = f"Closed today, would open with {' and '.join(would['skills'])}"
        elif look == "almost":
            word = f"Closed, {count(len(away), 'skill')} away: {', '.join(away)}"
        url = job["url"] if job["source"] != "pasted" and job["url"].startswith("https://") else ""
        groups[look].append({
            "job_id": job["id"], "heading": "", "group": HEADINGS[look], "verdict": door["verdict"], "word": safe(word),
            "title": safe(job["title"] or "Untitled job"),
            "place": safe(", ".join(filter(None, [job["company"], job["location"]]))),
            "why": "" if door["verdict"] == "closed" else safe(door.get("why")),
            "quote": safe(door.get("quote")), "blockers": lines(door["blockers"]), "met": lines(met),
            "met_summary": "" if not met else f"Meets {count(len(met), 'must-have')}" if door["verdict"] == "unsure"
                           else f"Meets {len(met)} of {total} must-haves",
            "facts": safe(" · ".join(filter(None, ["Pasted by you" if job["source"] == "pasted" else TRUST[job["trust"]],
                                                   date_text(job.get("date")), job.get("pay")]))),
            "link": safe(url), "source": safe(source_text(job)),
            "know_label": ("I know this" if len(away) == 1 else "I know these") if look == "almost" else "",
            "away": len(away),
        })
    groups["almost"].sort(key=lambda card: card["away"])
    return [card for group in groups.values() for card in group]


def shown(all_cards: list[dict], door: str, page: int) -> tuple[list[dict], dict]:
    """The cards on screen: those behind one kind of door, one page at a time. Also what the page buttons need."""
    matching = [card for card in all_cards if door in ("all", card["verdict"])]
    pages = max(1, -(-len(matching) // PER_PAGE))  # rounded up
    page = min(max(page, 1), pages)
    start = (page - 1) * PER_PAGE
    visible, group = [], ""
    for card in matching[start:start + PER_PAGE]:
        # A heading where a group starts, and again at the top of a new page.
        visible.append({**card, "heading": card["group"] if card["group"] != group else ""})
        group = card["group"]
    text = f"{start + 1} to {start + len(visible)} of {len(matching)}" if visible else ""
    return visible, {"door": door, "page": page, "pages": pages, "previous": page - 1, "next": page + 1,
                     "all": len(all_cards), "text": text}


def counts(jobs: list[dict], all_doors: list[dict], running: bool) -> dict:
    result = {verdict: sum(door["verdict"] == verdict for door in all_doors) for verdict in ("open", "closed", "unsure")}
    checked = count(len(all_doors), "job") + " checked" + (" so far" if running else "")
    result["checked"] = f"{checked}, {len(jobs)} found" if len(jobs) > len(all_doors) else checked
    return result if jobs else {**result, "checked": ""}


# ---------- Steps ----------


def job_name(job_id: str, jobs: list[dict]) -> str:
    job = next((job for job in jobs if job["id"].lower() == str(job_id).strip().lower()), None)
    return f"{job['id']}, {' at '.join(filter(None, [job['title'], job['company']]))}" if job else str(job_id)


def input_text(values: dict, jobs: list[dict]) -> str:
    lines = []
    for name, value in values.items():
        if value in ("", None, []):
            continue
        if name.endswith("job_id"):
            value = job_name(value, jobs)
        elif isinstance(value, list):
            value = ", ".join(str(item.get("needs", item)) if isinstance(item, dict) else str(item) for item in value)
        lines.append(f"{name.replace('_', ' ').capitalize()}: {value}")
    return "\n".join(lines)


def result_text(step: dict, jobs: list[dict]) -> str:
    """One line that says what a step achieved."""
    if step["ok"] is None:
        return "Working…"
    if not step["ok"]:
        return step["result"]
    data, tool = parsed(step["result"]), step["tool"]
    found = data.get("jobs")
    if tool == "search_jobs" and found is not None:
        return f"Found {count(len(found), 'job')}"
    if tool == "find_company_jobs":
        answer = (data.get("confirmation") or {}).get("result")
        if answer:
            return ("Confirmed: this job is on the company's own board" if answer == "confirmed"
                    else "This job was not found on the company's own board")
        return f"Found {count(len(found or []), 'suitable job')} on the company's own board"
    if tool == "read_job":
        return f"Read {job_name(data.get('id', ''), jobs)}"
    if tool == "check_door":
        verdict = data.get("recorded")
        return "Recorded as unsure" if verdict == "unsure" else f"Quote found in the posting. Recorded as {verdict}"
    if tool == "count_doors":
        text = f"{data.get('open', 0)} open, {data.get('closed', 0)} closed, {data.get('unsure', 0)} unsure"
        opened = (data.get("what_if") or {}).get("newly_opened")
        if opened is None:
            return text
        return f"{text}. {count(len(opened), 'more door') + ' would open' if opened else 'No more doors would open'}"
    if tool == "save_job":
        return f"Saved as {data.get('id')}"
    return "Done"


def steps(saved: list[dict], jobs: list[dict]) -> list[dict]:
    shown, failed_before = [], False
    for step in saved:
        failed = step["ok"] is False
        tag = "Didn't work" if failed else "Back on track" if failed_before and step["ok"] else ""
        failed_before = failed
        details = json.dumps({"input": step["input"], "result": parsed(step["result"]) or step["result"]}, indent=2, ensure_ascii=False)
        shown.append({"n": step["n"], "why": safe(step["why"]), "tool": safe(step["tool"]),
                      "input": safe(input_text(step["input"], jobs)), "result": safe(result_text(step, jobs))[:600],
                      "hint": "", "tag": tag, "details": safe(details[:3000]),
                      "time": "" if step["ok"] is None else f"{step['ms'] / 1000:.1f} s"})
    return shown


# ---------- Searches ----------


def unopened(saved: dict) -> list[dict]:
    """Jobs that were found but not checked, so a later search can go on with them."""
    done = {door["job_id"] for door in saved.get("doors", [])} | set(saved.get("unreadable", []))
    return [job for job in saved.get("jobs", []) if job["id"] not in done]


def can_check_more(details: dict, saved: dict) -> bool:
    if not saved.get("doors") or not unopened(saved):
        return False
    # After "what if I learn X", older doors were judged without X. A new search is the honest next step.
    skills = (details.get("profile") or {}).get("skills", [])
    return not (details.get("kind") == "know" and any(
        item["type"] == "skill" and doors.has_skills(item["needs"], skills)
        for door in saved["doors"] for item in door["blockers"]))


def label(folder: Path) -> str:
    details = runs.read(folder, "input.json")
    kind = details.get("kind")
    what = {"search": (details.get("profile") or {}).get("role") or "Search", "whatif": "What if", "know": "What if",
            "more": "More jobs", "request": "Request"}.get(kind, "Search")
    when = datetime.fromisoformat(details["started"]).strftime("%d %b, %H:%M") if details.get("started") else ""
    return safe(f"{what[:40]}, {when}, {count(len(runs.read(folder, 'steps.json').get('steps', [])), 'step')}")


def log_markdown(folder: Path) -> str:
    """A readable record of one search, written by code, with emails, phone numbers and keys removed."""
    details, saved, ran = (runs.read(folder, name) for name in ("input.json", "jobs.json", "steps.json"))
    block = lambda value: f"```\n{value if isinstance(value, str) else json.dumps(value, indent=2, ensure_ascii=False)}\n```"
    parts = ["# WhichDoor run log", f"- Date: {details.get('started')}\n- Kind: {details.get('kind')}",
             "## Profile", block(details.get("profile") or {}), "## Goal", block(details.get("request", ""))]
    for step in ran.get("steps", []):
        parts += [f"## Step {step['n']}: {step['tool']}", f"Why: {step['why']}", block(step["input"]),
                  "Result:" if step["ok"] else "Failed:", block(parsed(step["result"]) or step["result"] or "(stopped)")]
    parts += ["## Final answer", block(ran.get("summary", "") or "(none)"), "## Doors", block(saved.get("doors", [])),
              "## How the run ended", " ".join(filter(None, [ran.get("ended"), ran.get("problem")]))]
    return redact.remove_keys(redact.redact("\n\n".join(parts) + "\n"))

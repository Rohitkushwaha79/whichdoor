"""The job tracker: your saved jobs, kept in one JSON file on your computer."""

import json
from datetime import date
from pathlib import Path
from typing import Literal

from fastmcp.exceptions import ToolError

import runs

FILE = Path(__file__).resolve().parent / "data" / "jobs.json"

Door = Literal["open", "closed", "unsure"]
Status = Literal["saved", "applied", "interview", "offer", "rejected"]

# Every error says what to do next, because the AI reads it and acts on it.


def load() -> dict:
    if not FILE.exists():
        return {"next_number": 1, "jobs": []}
    try:
        data = json.loads(runs.patiently(lambda: FILE.read_text(encoding="utf-8")))
        data["next_number"], data["jobs"]  # both must be there
    except (ValueError, KeyError, TypeError):
        # Stop here, so that a damaged file is never written over.
        raise ToolError(f"The tracker file is damaged, so nothing was changed. Ask the user to fix or rename {FILE}.")
    return data


def store(data: dict) -> None:
    runs.write(FILE.parent, FILE.name, data)  # swaps in one step, so a crash never leaves half a file


def find(data: dict, job_id: str) -> dict:
    for job in data["jobs"]:
        if job["id"].lower() == job_id.strip().lower():
            return job
    raise ToolError(f"No saved job has the id '{job_id}'. Call list_jobs to see the saved jobs and their ids.")


def add(title: str, company: str, door: Door, blocker: str, link: str) -> dict:
    title, company, link = title.strip(), company.strip(), link.strip()
    if not title or not company:
        raise ToolError("A job needs a title and a company. Call save_job again with both.")

    if link and not link.startswith(("https://", "http://")):  # it becomes a link you can click
        raise ToolError("The link must start with https://. Pass the url as search_jobs returned it, or leave it out.")

    data = load()
    for job in data["jobs"]:
        # Two links tell two postings apart. Without them, the title and company must do.
        if link and job["link"]:
            same = link == job["link"]
        else:
            same = (title.lower(), company.lower()) == (job["title"].lower(), job["company"].lower())
        if same:
            raise ToolError(f"This job is already saved as {job['id']}. Use update_job to change it.")

    # The number only goes up, so the id of a deleted job is never used again.
    job = {
        "id": f"J{data['next_number']}",
        "title": title,
        "company": company,
        "door": door,
        "blocker": "" if door == "open" else blocker.strip(),  # nothing blocks an open job
        "link": link,
        "status": "saved",
        "note": "",
        "added": date.today().isoformat(),
    }
    data["jobs"].append(job)
    data["next_number"] += 1
    store(data)
    return job


def update(job_id: str, changes: dict) -> dict:
    changes = {name: value for name, value in changes.items() if value is not None}
    if not changes:
        raise ToolError("Nothing to change. Give at least one of: status, door, blocker, note.")
    data = load()
    job = find(data, job_id)
    job.update(changes)
    if job["door"] == "open":
        job["blocker"] = ""
    store(data)
    return job


def delete(job_id: str) -> dict:
    data = load()
    job = find(data, job_id)
    data["jobs"].remove(job)
    store(data)
    return job

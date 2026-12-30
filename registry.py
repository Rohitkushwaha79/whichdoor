"""Every job and verdict of one search, and what the tools remember. It issues the ids the AI uses,
so the AI can only ever name a job that a real source returned.

With a folder, everything is written to jobs.json after each change. The web app reads that file
to draw the cards. Without one (the terminal), it lives in memory.
"""

import hashlib
from pathlib import Path
from urllib.parse import parse_qsl, urlencode, urlsplit

import redact
import runs

LIMITS = {"title": 200, "company": 100, "location": 200, "snippet": 500}


def url_key(link: str) -> str:
    """Two links that differ only in tracking details lead to the same posting."""
    parts = urlsplit(link.strip())
    if not parts.hostname:
        return link.strip()
    query = sorted((name, value) for name, value in parse_qsl(parts.query, keep_blank_values=True)
                   if not name.lower().startswith(("utm_", "lever-source")) and name.lower() not in ("gclid", "fbclid", "gh_src"))
    return parts.hostname.removeprefix("www.") + parts.path.rstrip("/") + ("?" + urlencode(query) if query else "")


def fingerprint(text: str | None) -> str:
    return hashlib.sha1((text or "").encode("utf-8")).hexdigest()


def clean(job: dict) -> dict:
    """Removes contact details and cuts long fields. Done on the only way in, so the text the AI reads
    and the text its quotes are checked against are always the same."""
    job = dict(job)
    for name in ("title", "snippet", "text"):
        if job.get(name):
            job[name] = redact.redact(job[name])
    for name, limit in LIMITS.items():
        if job.get(name):
            job[name] = job[name][:limit]
    return job


class Registry:
    def __init__(self, folder: Path | None = None):
        self.folder = folder
        saved = runs.read(folder, "jobs.json") if folder else {}
        self.jobs: dict[str, dict] = {job["id"]: job for job in saved.get("jobs", [])}
        self.doors: dict[str, dict] = {door["job_id"]: door for door in saved.get("doors", [])}
        self.merged: dict[str, str] = saved.get("merged", {})  # old id -> the job it turned out to be
        self.memory: dict[str, dict] = saved.get("memory", {})  # per job, for check_door
        self.read: dict[str, str] = saved.get("read", {})  # id -> fingerprint of the text the AI saw
        self.unreadable: set[str] = set(saved.get("unreadable", []))
        self.opened: set[str] = set()  # postings opened in this search, for the limit
        self.shown_web = bool(self.doors)

    def save(self) -> None:
        if self.folder:
            runs.write(self.folder, "jobs.json", {
                "jobs": list(self.jobs.values()), "doors": list(self.doors.values()), "merged": self.merged,
                "memory": self.memory, "read": self.read, "unreadable": sorted(self.unreadable)})

    def resolve(self, job_id: str) -> str:
        """Small models write "j4", "J4." or just "4"."""
        tidy = "".join(job_id.split()).rstrip(".,;:").upper()
        if tidy.isdigit():
            tidy = f"J{tidy}"
        return self.merged.get(tidy, tidy)

    def get(self, job_id: str) -> dict | None:
        return self.jobs.get(self.resolve(job_id))

    def find_url(self, url: str) -> dict | None:
        if not url:
            return None
        key = url_key(url)
        return next((job for job in self.jobs.values() if job.get("url") and url_key(job["url"]) == key), None)

    def add(self, job: dict, trust: str) -> dict:
        """Returns the job already there when the link is known."""
        known = self.find_url(job.get("url", ""))
        if known:
            if trust == "official" and known["trust"] == "unconfirmed":
                return self.update(known["id"], {**job, "text": job.get("text") or known.get("text"), "trust": trust})
            return known
        number = max((int(job_id[1:]) for job_id in [*self.jobs, *self.merged]), default=0) + 1
        added = {"title": "", "company": "", "location": "", "url": "", "source": "web", "date": None, "pay": "",
                 "type": None, "snippet": "", "text": None, "ref": None, **clean(job), "id": f"J{number}", "trust": trust}
        self.jobs[added["id"]] = added
        self.save()
        return added

    def update(self, job_id: str, changes: dict) -> dict:
        """When the new link belongs to another job, the two become one. A verdict is dropped when the text
        changes, because the new text may demand more."""
        job = self.jobs[self.resolve(job_id)]
        updated = {**job, **clean(changes), "id": job["id"]}
        twin = next((other for other in self.jobs.values()
                     if other["id"] != job["id"] and updated["url"] and url_key(other["url"]) == url_key(updated["url"])), None)
        judged_text = job.get("text")
        if twin:
            updated["text"] = updated.get("text") or twin.get("text")
            if twin["id"] in self.doors:
                self.doors[job["id"]] = {**self.doors.pop(twin["id"]), "job_id": job["id"]}
                judged_text = twin.get("text")
            del self.jobs[twin["id"]]
            self.merged[twin["id"]] = job["id"]
        self.jobs[job["id"]] = updated
        if updated.get("text") != judged_text:
            self.doors.pop(job["id"], None)
        self.save()
        return updated

    def set_door(self, door: dict) -> None:
        self.doors[door["job_id"]] = door
        self.save()

    def mark_read(self, job: dict) -> None:
        self.read[job["id"]] = fingerprint(job.get("text"))
        self.save()

    def has_read(self, job: dict) -> bool:
        return bool(job.get("text")) and self.read.get(job["id"]) == fingerprint(job["text"])

    def not_judged(self) -> list[str]:
        """Jobs the AI opened, or you pasted, that have no verdict yet."""
        return [job_id for job_id, job in self.jobs.items()
                if (job_id in self.opened or job_id in self.read or job["source"] == "pasted") and job_id not in self.doors]

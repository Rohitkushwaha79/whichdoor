"""One folder per search, in data/runs/. Each file in it has one writer.

  input.json  written by the app:    what was asked, the profile, pasted jobs
  jobs.json   written by the server: jobs, doors (verdicts), and what the tools remember
  steps.json  written by the app:    the steps, the summary and how it ended
"""

import json
import os
import shutil
import time
from datetime import datetime, timedelta
from pathlib import Path

DATA = Path(__file__).resolve().parent / "data"
MAX_RUNS = 20
TEXT_LIFETIME = timedelta(days=1)  # job texts are deleted after this


def runs_folder() -> Path:
    return DATA / "runs"


def patiently(action):
    """Windows refuses to open or replace a file that another program is using at that moment, so try again."""
    for _ in range(40):
        try:
            return action()
        except PermissionError:
            time.sleep(0.05)
    return action()


def read(folder: Path, name: str, default=None):
    """The content of one file, or `default` when it is missing or damaged."""
    try:
        return json.loads(patiently(lambda: (folder / name).read_text(encoding="utf-8")))
    except (OSError, ValueError):
        return {} if default is None else default


def write(folder: Path, name: str, data) -> None:
    """Replaces the file in one step, so a reader never sees half of it."""
    folder.mkdir(parents=True, exist_ok=True)
    draft = folder / f"{name}.tmp"
    draft.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")
    patiently(lambda: os.replace(draft, folder / name))


def new_run(details: dict) -> Path:
    folder = runs_folder() / datetime.now().strftime("%Y%m%d-%H%M%S-%f")
    write(folder, "input.json", {**details, "started": datetime.now().isoformat(timespec="seconds")})
    prune()
    return folder


def all_runs() -> list[Path]:
    """Newest first. The folder names are dates, so sorting by name sorts by time."""
    if not runs_folder().exists():
        return []
    return sorted((path for path in runs_folder().iterdir() if (path / "input.json").exists()), reverse=True)


def find(run_id: str) -> Path | None:
    """Only an id that is in the list is accepted, so a made-up one cannot point anywhere else."""
    return next((folder for folder in all_runs() if folder.name == run_id), None)


def prune() -> None:
    for number, folder in enumerate(all_runs()):
        if number >= MAX_RUNS:
            shutil.rmtree(folder, ignore_errors=True)
            continue
        started = read(folder, "input.json").get("started")
        if not started or datetime.now() - datetime.fromisoformat(started) < TEXT_LIFETIME:
            continue
        saved = read(folder, "jobs.json")
        if any(job.get("text") for job in saved.get("jobs", [])):
            for job in saved["jobs"]:
                job["text"] = None
            write(folder, "jobs.json", saved)


def clear_all() -> None:
    """Deletes everything the app saved about you. The keys in .env are not in data/, so they stay."""
    if DATA.exists():
        shutil.rmtree(DATA)

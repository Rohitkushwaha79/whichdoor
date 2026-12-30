"""The screen: your saved jobs, drawn with Prefab."""

from collections import Counter

from prefab_ui.app import PrefabApp
from prefab_ui.components import Card, Column, DataTable, DataTableColumn, Div, Heading, Link, Muted, Progress, Text

from theme import THEME

APPLIED = ("applied", "interview", "offer")


def safe(text: str) -> str:
    """Prefab runs what it finds between {{ and }}. Job titles come from the web, so that is broken up."""
    return text.replace("{{", "{ {")


def how_many(jobs: list[dict]) -> str:
    return f"{len(jobs)} saved job{'' if len(jobs) == 1 else 's'}"


def summary(jobs: list[dict]) -> str:
    """What the screen shows, in words, for the AI."""
    doors = Counter(job["door"] for job in jobs)
    return (f"The dashboard is on the screen: {how_many(jobs)}, {doors['open']} open, "
            f"{doors['closed']} closed, {doors['unsure']} unsure.")


def top_blockers(jobs: list[dict]) -> list[dict]:
    names, counts = {}, Counter()
    for job in jobs:
        blocker = job["blocker"].strip()
        if job["door"] == "closed" and blocker:
            names.setdefault(blocker.lower(), blocker)  # "needs C++" and "Needs C++" are one
            counts[blocker.lower()] += 1
    return [{"blocker": safe(names[key]), "jobs": count} for key, count in counts.most_common(5)]


def build(jobs: list[dict]) -> PrefabApp:
    doors = Counter(job["door"] for job in jobs)
    blockers = top_blockers(jobs)
    # Made before the layout: a component made inside a `with` block is added to the screen there and then.
    rows = [
        {
            "title": safe(job["title"]),
            "company": safe(job["company"]),
            "door": job["door"].title(),
            "blocker": safe(job["blocker"]) or "-",
            "status": job["status"].title(),
            "link": Link("View", href=job["link"], target="_blank") if job["link"] else "",
        }
        for job in jobs
    ]

    with Column(gap=4, css_class="wd-dash") as view:
        Heading("Your job doors", css_class="wd-title-big")
        if not jobs:
            Text("No saved jobs yet. Ask the agent to find jobs and save the good ones.")
        else:
            Muted(how_many(jobs))
            applied = sum(job["status"] in APPLIED for job in jobs)
            with Div(css_class="wd-tiles wd-four"):
                for tone, label, value in [("open", "Open", doors["open"]), ("closed", "Closed", doors["closed"]),
                                           ("unsure", "Not sure", doors["unsure"]), ("applied", "Applied", applied)]:
                    with Div(css_class=f"wd-tile wd-{tone}"):
                        Text(str(value), css_class="wd-count")
                        Muted(label)
            if blockers:
                with Card(css_class="p-4"):
                    with Column(gap=3):
                        Heading("What blocks you most", level=3)
                        for blocker in blockers:  # a label above its bar, so that long text stays whole
                            Text(f"{blocker['blocker']}  ({blocker['jobs']} of {doors['closed']} closed jobs)")
                            Progress(value=blocker["jobs"], max=doors["closed"])
            DataTable(
                columns=[
                    DataTableColumn(key="title", header="Job", sortable=True),
                    DataTableColumn(key="company", header="Company", sortable=True),
                    DataTableColumn(key="door", header="Door", sortable=True),
                    DataTableColumn(key="blocker", header="What blocks you", sortable=True),
                    DataTableColumn(key="status", header="Status", sortable=True),
                    DataTableColumn(key="link", header=""),
                ],
                rows=rows,
                search=True,
            )
    return PrefabApp(view=view, title="WhichDoor", theme=THEME)

"""How good are the verdicts? Runs the real agent over labelled postings and compares.

  python scripts/accuracy.py           uses your free Gemini allowance, and continues where it stopped
  python scripts/accuracy.py --fresh   starts again
  python scripts/accuracy.py --report  only the numbers, from the answers saved before

The labels come from the extension (tag v1.0.0). The posting texts belong to the employers, so they are
not in git: they are read from test/eval/cache, which the extension's test downloaded.
"""

import asyncio
import json
import re
import subprocess
import sys
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from fastmcp import Client  # noqa: E402

import agent  # noqa: E402
import prompts  # noqa: E402
import registry  # noqa: E402
import server  # noqa: E402
from gemini import Gemini, ModelError  # noqa: E402

CACHE = ROOT / "test" / "eval" / "cache"
RESULTS, REPORT = CACHE / "python_results.json", CACHE / "python_report.md"
BATCH, PAUSE = 6, 45  # postings per run, and seconds between runs
TOOLS = ("read_job", "check_door", "count_doors")  # the jobs are given, so nothing is searched

# The person every label was written for.
PROFILE = {"role": "any job I can get", "skills": ["Python", "Excel"], "years": 0, "country": "IN", "place": "any city",
           "education": "Bachelor's degree. Speaks English only.", "languages": "", "filters": {}}


def load_postings() -> list[dict]:
    raw = subprocess.run(["git", "show", "v1.0.0:test/eval/labels.json"], cwd=ROOT, capture_output=True, check=True).stdout
    postings = []
    for label in json.loads(raw)["postings"]:
        saved = CACHE / f"{label['id']}.json"
        if "text" not in label and not saved.exists():
            print(f"No saved text for {label['id']}, so it is left out.")
            continue
        postings.append({**label, "text": label.get("text") or json.loads(saved.read_text(encoding="utf-8"))["text"]})
    return postings


class OnlyTheseTools:
    """The MCP client, showing the AI only the tools this test needs."""

    def __init__(self, client: Client):
        self.client = client

    async def list_tools(self):
        return [tool for tool in await self.client.list_tools() if tool.name in TOOLS]

    async def call_tool(self, *args, **kwargs):
        return await self.client.call_tool(*args, **kwargs)


async def judge(batch: list[dict]) -> tuple[list[dict], str]:
    """One run of the agent over a few postings. Returns its answers, and why to stop if it cannot go on."""
    jobs = server.session.jobs = registry.Registry()
    server.session.profile = PROFILE
    label_of = {}
    for label in batch:
        source = "pasted" if label["source"] == "invented" else label["source"]
        job = jobs.add({"title": label["title"], "company": label["company"], "location": label["location"],
                        "url": label.get("url") or f"https://example.com/{label['id']}", "source": source,
                        "text": label["text"]}, "official")
        label_of[job["id"]] = label["id"]

    def unfinished():
        waiting = [job_id for job_id in jobs.read if job_id not in jobs.doors]
        return (f"You read {', '.join(waiting)} but recorded no verdict. Call check_door for each of them, "
                "then count_doors, and then write the final summary again.") if waiting else None

    model, stop = Gemini(), ""
    try:
        async with Client(server.mcp) as client:
            await agent.run(prompts.goal(PROFILE, list(label_of)), "", model, OnlyTheseTools(client),
                            show=lambda line: None, instructions=prompts.search_instructions(), unfinished=unfinished)
    except ModelError as error:
        stop = str(error)
    answers = [{"id": label_of[door["job_id"]], "verdict": door["verdict"], "why": door["why"], "model": model.models[0],
                "quotes": [quote for quote in [door.get("quote"), *(item["quote"] for item in door["blockers"])] if quote]}
               for door in jobs.doors.values()]
    return answers, stop


# ---------- Scoring. The quote check is written again here: a measurement must not rely on what it measures. ----------


def normalise(text: str) -> str:
    text = text.lower()
    text = re.sub("[\u2018\u2019\u201a\u201b\u2032`\u00b4]", "'", text)
    text = re.sub("[\u201c\u201d\u201e\u201f\u2033\u00ab\u00bb]", '"', text)
    text = re.sub("[\u2010-\u2015\u2212]", "-", text)
    return " ".join(re.sub("[\u200b-\u200d\ufeff]", "", text).split())


def report(postings: list[dict], answers: dict[str, dict]) -> str:
    checked = [(label, answers[label["id"]]) for label in postings if label["id"] in answers]
    quotes = [normalise(quote) in normalise(label["text"]) for label, answer in checked for quote in answer["quotes"]]
    decided = [(label, answer) for label, answer in checked if answer["verdict"] != "unsure"]
    closed = [(label, answer) for label, answer in checked if label["expected"] == "closed"]
    rows = [
        ("Shown quotes that exist in the posting", sum(quotes), len(quotes), "100%", lambda value: value == 100),
        ('Verdicts matching the label, excluding "unsure"', sum(a["verdict"] == l["expected"] for l, a in decided),
         len(decided), "At least 80%", lambda value: value >= 80),
        ('"Unsure" verdicts', len(checked) - len(decided), len(checked), "At most 20%", lambda value: value <= 20),
        ("Closed jobs wrongly marked open", sum(a["verdict"] == "open" for l, a in closed), len(closed),
         "At most 1 in 20", lambda value: value <= 5),
    ]
    lines = ["# Accuracy of the Python app", "",
             f"Date: {date.today()}. Postings checked: {len(checked)} of {len(postings)}. "
             "Labels were drafted by AI and await human review.", "",
             "| Measure | Result | Target | Met |", "|---|---|---|---|"]
    for name, hits, total, target, passes in rows:
        value = 100 * hits / total if total else None
        shown = "not measured" if value is None else f"{value:.0f}% ({hits} of {total})"
        lines.append(f"| {name} | {shown} | {target} | {'-' if value is None else 'Yes' if passes(value) else 'No'} |")
    misses = [(label, answer) for label, answer in checked if answer["verdict"] != label["expected"]]
    lines += ["", f"## Misses ({len(misses)})", ""]
    for label, answer in misses:
        lines += [f"- **{label['id']}** {label['title']}, {label['company']}: expected {label['expected']}, got {answer['verdict']}",
                  f"  - Why the label says so: {label['reason']}",
                  f"  - Agent quoted: {'; '.join(repr(q) for q in answer['quotes']) or '(nothing)'}",
                  f"  - Agent's reason: {answer['why']}"]
    return "\n".join(lines) + "\n"


async def main() -> None:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    CACHE.mkdir(parents=True, exist_ok=True)
    postings = load_postings()
    answers = {}
    if RESULTS.exists() and "--fresh" not in sys.argv:
        answers = json.loads(RESULTS.read_text(encoding="utf-8"))

    if "--report" not in sys.argv:
        waiting = [label for label in postings if label["id"] not in answers]
        for start in range(0, len(waiting), BATCH):
            if start:
                await asyncio.sleep(PAUSE)
            found, stop = await judge(waiting[start:start + BATCH])
            answers.update({answer["id"]: answer for answer in found})
            RESULTS.write_text(json.dumps(answers, indent=1, ensure_ascii=False), encoding="utf-8")
            print(f"{len(answers)} of {len(postings)} answered", flush=True)
            if stop:
                print(f"Stopped: {stop} Run the same command again later to continue.")
                break

    text = report(postings, answers)
    REPORT.write_text(text, encoding="utf-8")
    print(f"\n{text}\nSaved to {REPORT}")


if __name__ == "__main__":
    asyncio.run(main())

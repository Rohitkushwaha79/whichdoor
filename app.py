"""The WhichDoor web app. Run:  python app.py   (add --read-only so that nothing saved can be changed)

The page only shows and sends. This file runs the agent, keeps track of the current search,
asks you before anything is changed, and answers the page.
"""

import asyncio
import base64
import os
import sys
import time
import uuid
import webbrowser
from pathlib import Path
from urllib.parse import urlsplit

import uvicorn
from fastapi import FastAPI, Request
from fastapi.responses import HTMLResponse, JSONResponse, PlainTextResponse, Response
from fastmcp import Client
from fastmcp.client.elicitation import ElicitResult
from fastmcp.client.transports import PythonStdioTransport
from fastmcp.exceptions import ToolError
from prefab_ui.app import PrefabApp
from starlette.middleware.trustedhost import TrustedHostMiddleware

import about
import agent
import doors
import prompts
import resume
import runs
import tracker
import views
from gemini import Gemini, ModelError

HERE = Path(__file__).resolve().parent
PORT = 8000
LOGO = Path(__file__).with_name("logo.svg")
MAX_BODY = 8_000_000  # bytes. A 5 MB resume grows to about 6.7 MB as text
ANSWER_WITHIN = 120  # seconds you have to say yes before it counts as no
MIN_POSTING = 80


def connect_to_server(folder: Path | None, ask, read_only: bool) -> Client:
    """Starts server.py for one operation, and stops it afterwards."""
    options = (["--run", str(folder)] if folder else []) + (["--read-only"] if read_only else [])
    transport = PythonStdioTransport(HERE / "server.py", args=options, keep_alive=False)
    return Client(transport, elicitation_handler=ask)


class WebApp:
    """What is going on right now. One thing runs at a time."""

    def __init__(self, connect=connect_to_server, model=Gemini, read_only: bool = False):
        self.connect, self.model, self.read_only = connect, model, read_only
        self.task: asyncio.Task | None = None
        self.folder: Path | None = next(iter(runs.all_runs()), None)  # the search on screen
        self.pasted: list[str] = []
        self.status, self.started, self.version = "", 0.0, 0
        self.question: dict | None = None
        self.answer: asyncio.Future | None = None
        self.outcome: dict | None = None
        self.screen: tuple | None = None
        self.view = ("all", 1)  # which doors the job list shows, and which page of them

    @property
    def running(self) -> bool:
        return self.task is not None and not self.task.done()

    def note(self, text: str, kind: str = "note") -> None:
        self.outcome = {"text": views.safe(text), "kind": kind}

    def begin(self, work, status: str) -> None:
        self.status, self.started, self.outcome = status, time.monotonic(), None
        self.task = asyncio.create_task(work)

    async def ask_user(self, message, response_type, params, context) -> ElicitResult:
        """A tool wants your yes. The AI never sees this question and cannot answer it."""
        self.answer = asyncio.get_running_loop().create_future()
        self.question = {"id": uuid.uuid4().hex[:8], "text": views.safe(message)}
        try:
            approved = await asyncio.wait_for(self.answer, ANSWER_WITHIN)
        except TimeoutError:
            approved = False
        finally:
            self.question = None
        if approved:
            return ElicitResult(action="accept", content={"approve": True})
        return ElicitResult(action="decline")

    # ---------- One search ----------

    async def search(self, folder: Path, request: str, instructions: str) -> None:
        ran = {"steps": [], "summary": "", "ended": "", "problem": ""}

        def on_step(step: dict) -> None:
            if step["ok"] is None:
                ran["steps"].append(step)
                self.status = step["why"] or f"Using {step['tool']}"
            else:
                ran["steps"][-1] = step
                self.status = "Thinking…"
            runs.write(folder, "steps.json", ran)

        def unfinished() -> str | None:
            saved = runs.read(folder, "jobs.json")
            judged = {door["job_id"] for door in saved.get("doors", [])}
            waiting = [job_id for job_id in saved.get("read", {}) if job_id not in judged]
            if not waiting:
                return None
            return (f"You read {', '.join(waiting)} but recorded no verdict. Call check_door for each of them, "
                    "then count_doors, and then write the final summary again.")

        def notify(text: str) -> None:
            self.status = text

        report: dict = {}
        try:
            runs.write(folder, "steps.json", ran)
            async with self.connect(folder, self.ask_user, self.read_only) as client:
                ran["summary"] = await asyncio.wait_for(agent.run(
                    request, "", self.model(notify=notify), client, show=lambda *_: None, open_screen=lambda _: None,
                    instructions=instructions, on_step=on_step, unfinished=unfinished, report=report,
                ), agent.TIME_LIMIT + ANSWER_WITHIN)
            ran.update(report)
        except asyncio.CancelledError:
            ran.update(ended="stopped", problem="You stopped this search.")
        except TimeoutError:
            ran.update(ended="limit", problem="This run reached its time limit.")
        except ModelError as error:
            ran.update(ended="error", problem=str(error))
        except Exception as error:  # anything else must still end the run and be shown
            print(f"The search failed: {error!r}", file=sys.stderr)
            ran.update(ended="error", problem="Something went wrong, and the search could not finish.")
        finally:
            runs.write(folder, "steps.json", ran)
            self.question = None
            self.version += 1
            if ran["ended"] != "error":
                self.pasted = []  # kept after a failure, so you need not paste it again

    def start_search(self, kind: str, profile: dict, request: str, instructions: str, keep_jobs: bool,
                     pasted: list[str] = (), added: list[str] = ()) -> None:
        previous = self.folder
        folder = runs.new_run({"kind": kind, "profile": profile, "request": request, "pasted": list(pasted),
                               "added": list(added)})
        if keep_jobs and previous:  # a follow-up goes on with the jobs and verdicts already there
            saved = runs.read(previous, "jobs.json")
            if saved:
                runs.write(folder, "jobs.json", saved)
        self.folder, self.view = folder, ("all", 1)
        self.begin(self.search(folder, request, instructions), "Thinking…")

    def start(self, data: dict) -> tuple[str, dict]:
        """Starts what the page asked for. Returns a message and field errors; both empty when it started."""
        kind, text = data.get("kind"), str(data.get("text", "")).strip()
        if self.running:
            return "Wait for the current work to finish, or press Stop.", {}
        if not os.getenv("GEMINI_API_KEY") and self.model is Gemini:
            return "Add GEMINI_API_KEY to .env first.", {}
        saved = runs.read(self.folder, "jobs.json") if self.folder else {}
        details = runs.read(self.folder, "input.json") if self.folder else {}
        added: list[str] = []  # skills "I know this" puts in your profile

        if kind == "search":
            profile, errors = about.check_profile(data.get("form") or {})
            if errors:
                return "Some fields need your attention.", errors
            if (profile["filters"].get("workplace") == "office" and not os.getenv("TAVILY_API_KEY")
                    and not self.pasted and " at " not in f" {profile['role'].lower()} "):
                return "On-site jobs come from the web search. Add TAVILY_API_KEY to .env, or choose another workplace.", {}
            about.save_profile(profile)
            pasted_ids = [f"J{number}" for number in range(1, len(self.pasted) + 1)]
            self.start_search(kind, profile, prompts.goal(profile, pasted_ids), prompts.search_instructions(), False, self.pasted)

        elif kind == "request":
            if not text:
                return "Type what you want first.", {}
            profile, errors = about.check_profile(data.get("form") or {})
            profile = profile or about.load_profile()
            if not profile:
                return "Fill the form first, so the agent knows who you are.", errors
            request = f"{about.profile_lines(profile)}\n\nMy request: {text}"
            self.start_search(kind, profile, request, prompts.ASK, True)

        elif kind in ("whatif", "know", "more"):
            profile = details.get("profile")
            if not profile or not saved.get("doors"):
                return "Search first, so there are doors to ask about.", {}
            if kind == "more":
                left = views.unopened(saved)
                if not left:
                    return "Every job that was found has been checked.", {}
                searched = [step["input"].get("role", "") for step in runs.read(self.folder, "steps.json").get("steps", [])]
                more = {"checked_ids": [door["job_id"] for door in saved["doors"]], "unopened": left,
                        "searches": list(dict.fromkeys(filter(None, searched)))}
                request = prompts.goal(profile, more=more)
            else:
                if kind == "know":
                    door = next((door for door in saved["doors"] if door["job_id"] == data.get("job_id")), None)
                    skills = doors.missing_skills(door) if door else []
                    if not skills:
                        return "That job has no missing skills to add.", {}
                    profile = {**profile, "skills": about.split_skills(", ".join([*profile["skills"], *skills]))}
                    about.save_profile(profile)
                    added, text = skills, f"learn {' and '.join(skills)}"
                if not text:
                    return "Type what you might learn, such as 'learn SQL'.", {}
                request = prompts.goal(profile, question=prompts.what_if_question(text))
            self.start_search(kind, profile, request, prompts.search_instructions(), True, added=added)
        else:
            return "Unknown action.", {}
        return "", {}

    # ---------- The tracker ----------

    async def change_tracker(self, tool: str, arguments: dict) -> None:
        try:
            async with self.connect(self.folder, self.ask_user, self.read_only) as client:
                result = await client.call_tool(tool, arguments, raise_on_error=False)
            text = result.content[0].text
            if not result.is_error:
                saved = views.parsed(text)
                self.note({"save_job": f"Saved as {saved.get('id')}.", "update_job": "Updated.",
                           "delete_job": "Deleted."}[tool])
            elif "said no" in text:
                self.note("Nothing was changed.")
            else:  # errors are written for the AI, so only the first sentence is for you
                self.note(text.split(". ")[0].rstrip(".") + ".", "problem")
        except asyncio.CancelledError:
            self.note("Stopped. Nothing was changed.")
        except Exception as error:
            print(f"The tracker change failed: {error!r}", file=sys.stderr)
            self.note("Something went wrong, and nothing may have changed.", "problem")
        finally:
            self.question = None
            self.version += 1

    async def dashboard(self) -> str:
        """The screen the MCP tool returns, as a web page. Made again only when the saved jobs change."""
        stamp = tracker.FILE.stat().st_mtime_ns if tracker.FILE.exists() else 0
        if not self.screen or self.screen[0] != stamp:
            async with self.connect(None, self.ask_user, self.read_only) as client:
                result = await client.call_tool("show_dashboard")
            page = PrefabApp.from_json(result.structured_content)
            page.title = "WhichDoor dashboard"
            self.screen = (stamp, page.html(renderer_mode="bundled"))
        return self.screen[1]

    # ---------- What the page shows ----------

    def state(self) -> dict:
        folder = self.folder
        details, saved, ran = ((runs.read(folder, name) if folder else {}) for name in ("input.json", "jobs.json", "steps.json"))
        jobs, all_doors, steps = saved.get("jobs", []), saved.get("doors", []), ran.get("steps", [])
        running = self.running
        would = views.what_if(steps) if details.get("kind") in ("whatif", "know") else {"skills": [], "opens": set()}

        outcome = self.outcome
        if not outcome and not running and ran.get("problem"):
            outcome = {"text": views.safe(ran["problem"]), "kind": "problem" if ran.get("ended") == "error" else "note"}
        if not outcome and not running and details.get("kind") == "search" and ran.get("ended") == "finished" and not all_doors:
            tip = "Remove a filter, or try a broader role." if details["profile"].get("filters") else "Try a broader role."
            outcome = {"text": f"No jobs were checked this time. {tip}", "kind": "note"}
        if not outcome and not running and details.get("added") and ran.get("ended") == "finished":
            names = " and ".join(details["added"])
            outcome = {"text": views.safe(f"{names} added to your profile. Search again to check every job with it."),
                       "kind": "note"}
        title = "In short"
        if details.get("kind") in ("whatif", "know"):
            opened = len(would["opens"])
            title = f"{views.count(opened, 'more door')} would open" if opened else "No more doors would open"

        try:
            tracked = tracker.load()["jobs"]
        except ToolError:
            tracked, outcome = [], {"text": "Your saved jobs file is damaged, so it is not shown.", "kind": "problem"}
        setup = [{"key": name, "help": text} for name, text in (
            ("GEMINI_API_KEY", "Needed. A free key: https://aistudio.google.com/apikey. Put it in .env and restart."),
            ("TAVILY_API_KEY", "For web search. A free key: https://app.tavily.com. Without it, only Himalayas is searched."),
        ) if not os.getenv(name)]
        seconds = int(time.monotonic() - self.started)
        cards, pager = views.shown(views.cards(jobs, all_doors, would), *self.view)
        return {
            "setup": setup, "running": running, "status": views.safe(self.status) if running else "",
            "clock": f"{seconds // 60}:{seconds % 60:02d}" if running else "", "question": self.question,
            "counts": views.counts(jobs, all_doors, running), "cards": cards, "pager": pager,
            "steps": views.steps(steps, jobs),
            "summary": {"title": title, "text": "" if running else views.safe(views.plain_text(ran.get("summary", "")))},
            "outcome": outcome or {"text": "", "kind": "note"},
            "can_more": not running and views.can_check_more(details, saved),
            "can_whatif": not running and bool(all_doors),
            "runs": [{"id": run.name, "label": views.label(run)} for run in runs.all_runs()],
            "run_id": folder.name if folder else "",
            "saved": [{name: views.safe(job[name]) for name in ("id", "title", "company", "status", "door", "blocker", "link")}
                      for job in tracked],
            "screen_version": self.version,
            "pasted": [{"index": number, "title": views.safe(text.strip().split("\n")[0][:80])}
                       for number, text in enumerate(self.pasted)],
        }


def create_app(web: WebApp) -> FastAPI:
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)

    def reply(ok: bool = True, message: str = "", **extra) -> dict:
        # Always status 200: the page's Fetch action drops the message of any other status.
        return {"ok": ok, "message": message, "state": web.state(), **extra}

    @app.middleware("http")
    async def guard(request: Request, call_next):
        """Another website open in your browser must not be able to use this app."""
        if request.method == "POST":
            origin = request.headers.get("origin")
            if (request.headers.get("content-type", "").split(";")[0] != "application/json"
                    or (origin and urlsplit(origin).netloc != request.headers.get("host"))):
                return JSONResponse({"ok": False, "message": "Not allowed."}, status_code=403)
            if int(request.headers.get("content-length") or 0) > MAX_BODY:
                return JSONResponse(reply(False, "That is too large. Choose a file under 5 MB."))
        return await call_next(request)

    # Only this computer's own names, so a website cannot reach the app by pointing its name here.
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1", "localhost"])

    @app.get("/", response_class=HTMLResponse)
    async def home():
        import page  # here, so the rest of the app can be tested without the screen
        html = page.build_page(about.to_form(about.load_profile()), web.state()).html(renderer_mode="bundled")
        return html.replace("</title>", '</title><link rel="icon" type="image/svg+xml" href="/logo.svg">', 1)

    @app.get("/screen", response_class=HTMLResponse)
    async def screen():
        return await web.dashboard()

    @app.get("/logo.svg")
    @app.get("/favicon.ico")  # browsers ask for this one by themselves
    async def logo():
        return Response(LOGO.read_bytes(), media_type="image/svg+xml")

    @app.get("/api/state")
    async def state():
        return web.state()

    @app.post("/api/resume")
    async def read_resume(data: dict):
        if web.running:
            return reply(False, "Wait for the current work to finish.")
        try:
            file = data["files"][0]
            text = resume.read_resume(base64.b64decode(file["data"], validate=True), file["name"])
            found = await resume.resume_to_profile(text, web.model(notify=lambda _: None))
        except (resume.ResumeError, ModelError) as error:
            return reply(False, str(error))
        except (KeyError, IndexError, TypeError, ValueError):
            return reply(False, "Choose one PDF, Word (.docx) or text file.")
        note = found.pop("note", "")
        form = about.to_form(about.load_profile())
        for name, value in found.items():
            form[name] = ", ".join(value) if name == "skills" else f"{value:g}" if name == "years" else value
        return reply(form=form, note=views.safe(note), filled=[name for name, value in found.items() if value != []])

    @app.post("/api/pasted")
    async def paste(data: dict):
        text = str(data.get("text", "")).strip()
        if len(text) < MIN_POSTING:
            return reply(False, "That looks too short to be a job posting. Paste the whole text.")
        if text in web.pasted:
            return reply(False, "You've already added this posting.")
        web.pasted.append(text[:20_000])
        return reply()

    @app.post("/api/pasted/remove")
    async def remove_pasted(data: dict):
        index = data.get("index")
        if isinstance(index, int) and 0 <= index < len(web.pasted):
            web.pasted.pop(index)
        return reply()

    @app.post("/api/runs")
    async def start(data: dict):
        message, errors = web.start(data)
        return reply(not message, message, errors=errors)

    @app.post("/api/runs/stop")
    async def stop(data: dict):
        if web.running:
            web.status = "Stopping…"
            web.task.cancel()
            await asyncio.wait([web.task], timeout=10)
        return reply()

    @app.post("/api/runs/open")
    async def open_run(data: dict):
        folder = runs.find(str(data.get("id", "")))
        if web.running or not folder:
            return reply(False, "That search cannot be shown now.")
        web.folder, web.outcome, web.view = folder, None, ("all", 1)
        return reply()

    @app.post("/api/view")
    async def view(data: dict):
        door, page = data.get("door"), str(data.get("page", ""))
        if door not in views.DOORS or not page.isdigit():
            return reply(False, "Choose All, Open, Closed or Not sure.")
        web.view = (door, int(page))
        return reply()

    @app.get("/api/runs/{run_id}/log.md")
    async def log(run_id: str):
        folder = runs.find(run_id)
        if not folder:
            return PlainTextResponse("There is no such search.", status_code=404)
        headers = {"Content-Disposition": f'attachment; filename="whichdoor-log-{folder.name[:15]}.md"'}
        return PlainTextResponse(views.log_markdown(folder), headers=headers)

    @app.post("/api/approvals")
    async def approve(data: dict):
        if not web.question or data.get("id") != web.question["id"] or web.answer.done():
            return reply(False, "That question is no longer open.")
        web.answer.set_result(data.get("approve") is True)
        web.question = None
        return reply()

    @app.post("/api/tracker")
    async def change(data: dict):
        action, job_id = data.get("action"), str(data.get("job_id", ""))
        if web.running:
            return reply(False, "Wait for the current work to finish, or press Stop.")
        calls = {"save": ("save_job", {"job_id": job_id}),
                 "update": ("update_job", {"job_id": job_id, "status": data.get("status")}),
                 "delete": ("delete_job", {"job_id": job_id})}
        if action not in calls or not job_id:
            return reply(False, "Choose a job and what to do with it.")
        web.begin(web.change_tracker(*calls[action]), "Changing your saved jobs…")
        await asyncio.wait([web.task], timeout=4)  # a save is done by now; a delete is waiting for your yes
        return reply()

    @app.post("/api/clear")
    async def clear(data: dict):
        if web.running:
            return reply(False, "Press Stop first.")
        runs.clear_all()
        web.folder, web.pasted, web.outcome, web.screen, web.view = None, [], None, None, ("all", 1)
        web.version += 1
        return reply(message="Your data was deleted.", form=about.to_form(None))

    return app


def main() -> None:
    port = int(sys.argv[sys.argv.index("--port") + 1]) if "--port" in sys.argv else PORT
    web = WebApp(read_only="--read-only" in sys.argv)
    address = f"http://127.0.0.1:{port}"
    print(f"WhichDoor is at {address}  (Ctrl+C stops it)")
    app = create_app(web)
    if "--no-browser" not in sys.argv:
        app.router.on_startup.append(lambda: webbrowser.open(address))
    uvicorn.run(app, host="127.0.0.1", port=port, log_level="warning")


if __name__ == "__main__":
    main()

"""Tests for the web app: a pretend AI, the real server inside the test, no keys or network."""

import json
import time

import pytest
from fastapi.testclient import TestClient
from fastmcp import Client

import about
import views
import app as web_app
import permissions
import registry
import runs
import server
import tracker

FORM = {"role": "data analyst", "skills": "Python, Excel", "years": "2", "country": "IN", "place": "", "education": "",
        "languages": "", "posted": "any", "workplace": "any", "type": "any", "level": "any"}
POSTING = ("Data Analyst at Kite Labs.\nRequirements:\n- 2 years of experience with Python\n"
           "- Strong SQL skills are required\nWe build tools for farmers and have done so for many years.\n" + "Our office. " * 10)


def call(number, name, **arguments):
    return {"type": "function_call", "id": f"c{number}", "name": name, "arguments": arguments}


def say(text):
    return {"type": "model_output", "content": [{"type": "text", "text": text}]}


class PretendModel:
    replies: list = []

    def __init__(self, notify=print):
        pass

    async def ask(self, instructions, history, tools):
        return PretendModel.replies.pop(0) if PretendModel.replies else [say("Done.")]


def connect(folder, ask, read_only):
    """The real MCP server, inside this process, set up as server.py would be."""
    permissions.READ_ONLY = read_only
    if folder:
        server.open_run(folder)
    else:
        server.session.jobs, server.session.profile = registry.Registry(), None
    return Client(server.mcp, elicitation_handler=ask)


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY", "test-key")
    monkeypatch.setattr(server.session, "jobs", registry.Registry())
    monkeypatch.setattr(server.session, "profile", None)
    monkeypatch.setattr(permissions, "READ_ONLY", False)
    PretendModel.replies = []
    web = web_app.WebApp(connect, PretendModel)
    with TestClient(web_app.create_app(web), base_url="http://127.0.0.1") as http:
        http.web = web
        yield http


def wait(client, until):
    for _ in range(200):
        state = client.get("/api/state").json()
        if until(state):
            return state
        time.sleep(0.05)
    raise AssertionError(f"Still waiting: {json.dumps(state)[:600]}")


def finished(state):
    return not state["running"]


def judge(met_sql=False):
    PretendModel.replies = [
        [call(1, "read_job", job_id="J1", why="See what it needs.")],
        [call(2, "check_door", job_id="J1", why="SQL is missing.", requirements=[
            {"type": "experience", "needs": "2 years", "quote": "2 years of experience with Python", "met": True},
            {"type": "skill", "needs": "SQL", "quote": "Strong SQL skills are required", "met": met_sql}])],
        [call(3, "count_doors", why="Count.")],
        [say("One door is closed: it needs SQL.")],
    ]


def search_pasted(client):
    judge()
    assert client.post("/api/pasted", json={"text": POSTING}).json()["ok"]
    answer = client.post("/api/runs", json={"kind": "search", "form": FORM}).json()
    assert answer["ok"], answer
    return wait(client, finished)


def test_a_search_shows_its_steps_and_a_door_with_the_blocking_line(client):
    state = search_pasted(client)
    assert [step["tool"] for step in state["steps"]] == ["read_job", "check_door", "count_doors"]
    assert state["counts"]["closed"] == 1
    card = state["cards"][0]
    assert card["heading"] == "Almost open" and card["know_label"] == "I know this"
    assert card["blockers"][0]["quote"] == "Strong SQL skills are required"
    assert state["summary"]["text"].startswith("One door is closed")
    assert state["pasted"] == [] and about.load_profile()["role"] == "data analyst"


def test_i_know_this_adds_the_skill_and_recounts(client):
    search_pasted(client)
    PretendModel.replies = [[call(4, "count_doors", why="Recount.", what_if_skills=["SQL"])], [say("It would open.")]]
    assert client.post("/api/runs", json={"kind": "know", "job_id": "J1"}).json()["ok"]
    state = wait(client, finished)
    assert state["cards"][0]["heading"] == "Would open"
    assert "SQL" in about.load_profile()["skills"]
    assert state["summary"]["title"] == "1 more door would open"


def test_a_job_can_be_saved_then_deleted_only_after_you_say_yes(client):
    search_pasted(client)
    assert client.post("/api/tracker", json={"action": "save", "job_id": "J1"}).json()["ok"]
    assert [job["id"] for job in wait(client, finished)["saved"]] == ["J1"]

    for approve, left in ((False, 1), (True, 0)):
        client.post("/api/tracker", json={"action": "delete", "job_id": "J1"})
        question = wait(client, lambda state: state["question"])["question"]
        assert "Delete J1" in question["text"]
        client.post("/api/approvals", json={"id": question["id"], "approve": approve})
        assert len(wait(client, finished)["saved"]) == left


def test_read_only_never_asks_and_changes_nothing(client):
    tracker.add("Analyst", "Kite", "unsure", "", "")
    client.web.read_only = True
    client.post("/api/tracker", json={"action": "delete", "job_id": "J1"})
    state = wait(client, finished)
    assert state["question"] is None and len(state["saved"]) == 1
    assert "read-only" in state["outcome"]["text"]


def test_stop_while_it_waits_for_your_answer_changes_nothing(client):
    tracker.add("Analyst", "Kite", "unsure", "", "")
    client.post("/api/tracker", json={"action": "delete", "job_id": "J1"})
    wait(client, lambda state: state["question"])
    client.post("/api/runs/stop", json={})
    assert len(wait(client, finished)["saved"]) == 1


def test_a_form_with_gaps_is_not_searched(client):
    answer = client.post("/api/runs", json={"kind": "search", "form": {**FORM, "role": "", "skills": ""}}).json()
    assert not answer["ok"] and set(answer["errors"]) == {"role", "skills"}
    assert runs.all_runs() == []


def test_past_searches_and_the_log(client):
    state = search_pasted(client)
    log = client.get(f"/api/runs/{state['run_id']}/log.md").text
    assert "check_door" in log and "Strong SQL skills" in log
    assert client.get("/api/runs/..%2F..%2Fsecret/log.md").status_code == 404


def test_clear_deletes_your_data(client):
    search_pasted(client)
    answer = client.post("/api/clear", json={}).json()
    assert answer["ok"] and answer["state"]["runs"] == [] and about.load_profile() is None


def test_other_websites_cannot_use_the_app(client):
    assert client.get("/api/state", headers={"host": "evil.example"}).status_code == 400
    assert client.post("/api/clear", data={"a": "b"}).status_code == 403
    assert client.post("/api/clear", json={}, headers={"origin": "https://evil.example"}).status_code == 403


def test_a_file_that_is_not_a_resume_says_what_to_do(client):
    answer = client.post("/api/resume", json={"files": [{"name": "photo.png", "data": "iVBORw0KGgo="}]}).json()
    assert not answer["ok"] and "PDF" in answer["message"]


def test_the_dashboard_is_the_screen_from_the_mcp_tool(client):
    tracker.add("Analyst", "Kite", "unsure", "", "")
    assert "Your job doors" in client.get("/screen").text


def test_a_failed_i_know_this_run_still_says_why(client, monkeypatch):
    search_pasted(client)

    async def fail(self, instructions, history, tools):
        raise web_app.ModelError("Gemini did not answer.")

    monkeypatch.setattr(PretendModel, "ask", fail)
    client.post("/api/runs", json={"kind": "know", "job_id": "J1"})
    assert wait(client, finished)["outcome"] == {"text": "Gemini did not answer.", "kind": "problem"}


def test_check_more_jobs_goes_on_with_the_ones_not_opened(client):
    PretendModel.replies = []
    judge()
    for posting in (POSTING, POSTING.replace("Kite Labs", "Blue River")):
        assert client.post("/api/pasted", json={"text": posting}).json()["ok"]
    client.post("/api/runs", json={"kind": "search", "form": FORM})
    state = wait(client, finished)
    assert state["can_more"] and state["counts"]["checked"] == "1 job checked, 2 found"

    PretendModel.replies = [[call(4, "read_job", job_id="J2", why="The other one.")],
                            [call(5, "check_door", job_id="J2", why="You fit.", requirements=[
                                {"type": "skill", "needs": "Python", "quote": "2 years of experience with Python", "met": True},
                                {"type": "skill", "needs": "SQL", "quote": "Strong SQL skills are required", "met": False}])],
                            [say("Checked one more.")]]
    assert client.post("/api/runs", json={"kind": "more"}).json()["ok"]
    state = wait(client, finished)
    assert len(state["cards"]) == 2 and not state["can_more"]


def some_cards(*verdicts):
    return [{"job_id": f"J{n}", "verdict": verdict, "group": "Open to you" if verdict == "open" else "Closed for now"}
            for n, verdict in enumerate(verdicts, start=1)]


def test_the_job_list_is_cut_into_pages():
    cards = some_cards(*["open"] * 6, *["closed"] * 6)
    first, pager = views.shown(cards, "all", 1)
    assert [card["job_id"] for card in first] == ["J1", "J2", "J3", "J4"]
    assert (pager["pages"], pager["all"], pager["text"]) == (3, 12, "1 to 4 of 12")
    assert [card["heading"] for card in first] == ["Open to you", "", "", ""]

    second, _ = views.shown(cards, "all", 2)
    assert [card["heading"] for card in second] == ["Open to you", "", "Closed for now", ""]
    assert views.shown(cards, "all", 99)[1]["page"] == 3, "a page that does not exist becomes the last one"


def test_one_kind_of_door_can_be_shown_alone():
    cards = some_cards("open", "closed", "open")
    shown, pager = views.shown(cards, "open", 1)
    assert [card["job_id"] for card in shown] == ["J1", "J3"] and pager["all"] == 3
    empty, pager = views.shown(cards, "unsure", 1)
    assert empty == [] and (pager["pages"], pager["text"]) == (1, "")


def test_the_page_can_ask_for_one_kind_of_door(client):
    reply = client.post("/api/view", json={"door": "closed", "page": 1}).json()
    assert reply["ok"] and reply["state"]["pager"]["door"] == "closed"
    assert not client.post("/api/view", json={"door": "purple", "page": 1}).json()["ok"]


def test_the_logo_is_the_tab_icon(client):
    for address in ("/logo.svg", "/favicon.ico"):
        reply = client.get(address)
        assert reply.headers["content-type"].startswith("image/svg+xml") and b"<svg" in reply.content
    assert 'rel="icon"' in client.get("/").text

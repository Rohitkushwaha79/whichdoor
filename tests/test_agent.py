"""Tests for the agent's loop. A pretend AI says which tools to call, so no key or network is needed."""

import pytest
from fastmcp import Client

import agent
import tracker
from server import mcp


@pytest.fixture(autouse=True)
def temporary_file(tmp_path, monkeypatch):
    monkeypatch.setattr(tracker, "FILE", tmp_path / "jobs.json")


def call(number: int, name: str, **arguments) -> dict:
    return {"type": "function_call", "id": f"c{number}", "name": name, "arguments": arguments}


def say(text: str) -> dict:
    return {"type": "model_output", "content": [{"type": "text", "text": text}]}


class PretendModel:
    """Replies with the next prepared steps, and remembers what it was sent."""

    def __init__(self, *replies: list[dict]):
        self.replies = list(replies)
        self.seen: list[list[dict]] = []

    async def ask(self, instructions, history, tools):
        self.seen.append(list(history))
        return self.replies.pop(0) if len(self.replies) > 1 else self.replies[0]


async def run(model, shown=None, screens=None):
    async with Client(mcp) as client:
        return await agent.run("Save the job", "Skills I have: Python", model, client,
                               show=(shown if shown is not None else []).append,
                               open_screen=(screens if screens is not None else []).append)


async def test_each_call_to_the_ai_carries_everything_before_it():
    model = PretendModel([call(1, "save_job", title="Analyst", company="Kite")], [call(2, "list_jobs")], [say("Saved.")])
    assert await run(model) == "Saved."
    assert [len(history) for history in model.seen] == [1, 3, 5]  # request, then call and result, again
    assert model.seen[2][:3] == model.seen[1]
    assert '"Kite"' in model.seen[2][4]["result"][0]["text"]


async def test_every_tool_call_and_result_is_shown():
    shown = []
    await run(PretendModel([call(1, "list_jobs")], [say("Nothing saved.")]), shown=shown)
    assert any(line.startswith("-> list_jobs") for line in shown)
    assert any(line.startswith('<- {"count":0') for line in shown)


async def test_a_tool_error_goes_back_to_the_ai_with_what_to_do():
    model = PretendModel([call(1, "delete_job", job_id="J9"), call(2, "no_such_tool")], [say("No such job.")])
    shown = []
    await run(model, shown=shown)
    answers = [step["result"][0]["text"] for step in model.seen[1] if step["type"] == "function_result"]
    assert "Call list_jobs" in answers[0]
    assert len(answers) == 2  # an unknown tool is answered too, and the run goes on
    assert any("ERROR" in line for line in shown)


async def test_the_dashboard_is_opened_on_the_users_screen():
    screens = []
    await run(PretendModel([call(1, "show_dashboard")], [say("There it is.")]), screens=screens)
    assert len(screens) == 1 and "$prefab" in screens[0]


async def test_a_run_that_never_finishes_is_stopped():
    model = PretendModel([call(1, "list_jobs")])
    assert "Stopped after" in await run(model)
    assert len(model.seen) == agent.MAX_TURNS


async def test_near_the_time_limit_the_ai_is_asked_to_finish(monkeypatch):
    monkeypatch.setattr(agent, "TIME_LIMIT", 0)
    model = PretendModel([say("All done.")])
    report = {}
    async with Client(mcp) as client:
        assert await agent.run("Find jobs", "", model, client, show=lambda _: None, report=report) == "All done."
    assert report["ended"] == "limit"
    assert model.seen[0][-1]["content"][0]["text"] == agent.FINISH_NOW


async def test_it_is_reminded_once_of_jobs_without_a_verdict():
    model = PretendModel([say("Finished.")])
    async with Client(mcp) as client:
        await agent.run("Find jobs", "", model, client, show=lambda _: None, unfinished=lambda: "Judge J1.")
    assert len(model.seen) == 2
    assert model.seen[1][-1]["content"][0]["text"] == "Judge J1."

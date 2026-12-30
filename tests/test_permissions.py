"""Tests for read-only mode and for asking the user before a change."""

import pytest
from fastmcp import Client
from fastmcp.client.elicitation import ElicitResult

import permissions
import tracker
from server import mcp


@pytest.fixture(autouse=True)
def one_saved_job(tmp_path, monkeypatch):
    monkeypatch.setattr(tracker, "FILE", tmp_path / "jobs.json")
    tracker.add("Data Analyst", "Kite Labs", "open", "", "")


class User:
    """Answers the server's questions the same way every time, and remembers them."""

    def __init__(self, says_yes: bool):
        self.says_yes = says_yes
        self.questions: list[str] = []

    async def __call__(self, message, response_type, params, context):
        self.questions.append(message)
        if self.says_yes:
            return ElicitResult(action="accept", content={"approve": True})
        return ElicitResult(action="decline")


async def call(user: User, tool: str, **arguments):
    async with Client(mcp, elicitation_handler=user) as client:
        return await client.call_tool(tool, arguments, raise_on_error=False)


def saved() -> list[dict]:
    return tracker.load()["jobs"]


async def test_delete_asks_first_and_names_the_job():
    user = User(says_yes=True)
    await call(user, "delete_job", job_id="J1")
    assert user.questions == ["Delete J1 'Data Analyst' at Kite Labs?"]
    assert saved() == []


async def test_saying_no_keeps_the_job_and_tells_the_ai_to_stop():
    result = await call(User(says_yes=False), "delete_job", job_id="J1")
    assert result.is_error
    assert "said no" in result.content[0].text and "Do not try again" in result.content[0].text
    assert len(saved()) == 1


async def test_a_change_asks_first_and_shows_what_will_change():
    user = User(says_yes=False)
    await call(user, "update_job", job_id="J1", status="applied")
    assert user.questions == ["Change J1 'Data Analyst' at Kite Labs: status = applied?"]
    assert saved()[0]["status"] == "saved"


async def test_an_app_that_cannot_ask_changes_nothing():
    async with Client(mcp) as client:  # no way to ask the user
        with pytest.raises(Exception, match="elicitation"):
            await client.call_tool("delete_job", {"job_id": "J1"})
    assert len(saved()) == 1


@pytest.mark.parametrize("tool, arguments", [
    ("save_job", {"title": "Engineer", "company": "Orbit"}),
    ("update_job", {"job_id": "J1", "status": "applied"}),
    ("delete_job", {"job_id": "J1"}),
])
async def test_read_only_refuses_every_change_without_asking(tool, arguments, monkeypatch):
    monkeypatch.setattr(permissions, "READ_ONLY", True)
    user = User(says_yes=True)
    result = await call(user, tool, **arguments)
    assert result.is_error and "read-only" in result.content[0].text
    assert user.questions == []
    assert [job["status"] for job in saved()] == ["saved"]


async def test_read_only_can_still_look(monkeypatch):
    monkeypatch.setattr(permissions, "READ_ONLY", True)
    result = await call(User(says_yes=True), "list_jobs")
    assert result.data["count"] == 1

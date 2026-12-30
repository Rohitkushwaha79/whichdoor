"""Contract tests: they call the server's tools over MCP, with no AI involved."""

import pytest
from fastmcp import Client
from fastmcp.client.elicitation import ElicitResult
from fastmcp.exceptions import ToolError

import tracker
from server import mcp

KITE = {"title": "Data Analyst", "company": "Kite Labs", "door": "open"}


@pytest.fixture(autouse=True)
def temporary_file(tmp_path, monkeypatch):
    """Every test gets its own empty tracker, so your real saved jobs are never touched."""
    monkeypatch.setattr(tracker, "FILE", tmp_path / "jobs.json")


async def say_yes(message, response_type, params, context):
    return ElicitResult(action="accept", content={"approve": True})


async def call(tool: str, **arguments):
    async with Client(mcp, elicitation_handler=say_yes) as client:
        return (await client.call_tool(tool, arguments)).data


async def test_the_server_offers_the_tools():
    async with Client(mcp) as client:
        tools = {tool.name: tool for tool in await client.list_tools()}
    assert {"save_job", "list_jobs", "update_job", "delete_job", "show_dashboard"} <= tools.keys()
    assert all(tool.description for tool in tools.values())


async def test_save_list_update_delete():
    assert (await call("save_job", **KITE))["id"] == "J1"
    assert (await call("list_jobs"))["count"] == 1

    changed = await call("update_job", job_id="J1", status="applied")
    assert (changed["status"], changed["door"]) == ("applied", "open")  # the rest stays
    assert (await call("list_jobs", status="saved"))["count"] == 0

    await call("delete_job", job_id="J1")
    assert (await call("list_jobs"))["count"] == 0
    assert (await call("save_job", **KITE))["id"] == "J2"  # a deleted id is not used again


async def test_an_unknown_id_says_what_to_do():
    with pytest.raises(ToolError, match="Call list_jobs"):
        await call("delete_job", job_id="J9")


async def test_a_job_is_not_saved_twice():
    await call("save_job", **KITE)
    with pytest.raises(ToolError, match="already saved as J1. Use update_job"):
        await call("save_job", title="data analyst ", company="KITE LABS")


async def test_two_postings_with_different_links_are_both_saved():
    await call("save_job", **KITE, link="https://kite.example/pune")
    assert (await call("save_job", **KITE, link="https://kite.example/delhi"))["id"] == "J2"


async def test_a_wrong_status_lists_the_right_ones():
    await call("save_job", **KITE)
    with pytest.raises(ToolError, match="applied"):
        await call("update_job", job_id="J1", status="done")


async def test_an_update_needs_something_to_change():
    await call("save_job", **KITE)
    with pytest.raises(ToolError, match="Give at least one of"):
        await call("update_job", job_id="J1")


async def test_a_damaged_file_is_not_written_over():
    tracker.FILE.write_text("not json", encoding="utf-8")
    with pytest.raises(ToolError, match="damaged"):
        await call("save_job", **KITE)
    assert tracker.FILE.read_text(encoding="utf-8") == "not json"


async def test_an_open_job_has_no_blocker():
    saved = await call("save_job", **KITE, blocker="None")
    assert saved["blocker"] == ""
    await call("update_job", job_id="J1", door="closed", blocker="Needs C++")
    assert (await call("update_job", job_id="J1", door="open"))["blocker"] == ""

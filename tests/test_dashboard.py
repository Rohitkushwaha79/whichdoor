"""Tests for the dashboard tool."""

import json

import pytest
from fastmcp import Client
from fastmcp.exceptions import ToolError

import tracker
from server import mcp


@pytest.fixture(autouse=True)
def temporary_file(tmp_path, monkeypatch):
    monkeypatch.setattr(tracker, "FILE", tmp_path / "jobs.json")


async def show():
    async with Client(mcp) as client:
        result = await client.call_tool("show_dashboard")
    return result.content[0].text, json.dumps(result.structured_content)


async def save(**job):
    async with Client(mcp) as client:
        await client.call_tool("save_job", job)


async def test_an_empty_tracker_says_so():
    words, screen = await show()
    assert "0 saved jobs" in words
    assert "No saved jobs yet" in screen


async def test_the_ai_gets_the_counts_and_the_screen_gets_the_jobs():
    await save(title="Data Analyst", company="Kite", door="open")
    await save(title="ML Engineer", company="Blue River", door="closed", blocker="Needs 5+ years")
    words, screen = await show()
    assert "2 saved jobs, 1 open, 1 closed" in words
    assert "Kite" in screen and "Needs 5+ years" in screen


async def test_text_from_the_web_cannot_run_in_the_screen():
    await save(title="{{ 6 * 7 }} Analyst", company="Kite")
    _, screen = await show()
    assert "{{ 6 * 7 }}" not in screen


async def test_a_link_must_be_a_web_address():
    with pytest.raises(ToolError, match="must start with https://"):
        await save(title="Analyst", company="Kite", link="javascript:alert(1)")

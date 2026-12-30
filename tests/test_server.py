"""Tests for the company search tool and how one job becomes official. A pretend job board answers."""

import httpx2
import pytest
from fastmcp import Client
from fastmcp.exceptions import ToolError

import boards
import registry
import server

TEXT = "Requirements: 2 years of experience with Python. " * 8


@pytest.fixture(autouse=True)
def pretend_board(monkeypatch):
    def handle(request):
        address = str(request.url)
        if address == "https://boards-api.greenhouse.io/v1/boards/kitelabs/jobs":
            return httpx2.Response(200, json={"jobs": [{
                "id": 7, "title": "Data Analyst", "company_name": "Kite Labs", "location": {"name": "Pune, India"},
                "absolute_url": "https://job-boards.greenhouse.io/kitelabs/jobs/7", "updated_at": "2026-12-01T00:00:00Z"}]})
        if address == "https://boards-api.greenhouse.io/v1/boards/kitelabs/jobs/7":
            return httpx2.Response(200, json={"content": f"<p>{TEXT}</p>"})
        return httpx2.Response(404, json={})

    monkeypatch.setattr(boards, "client", lambda: httpx2.AsyncClient(transport=httpx2.MockTransport(handle)))
    monkeypatch.setattr(server.session, "jobs", registry.Registry())
    monkeypatch.setattr(server.session, "profile", {"role": "data analyst", "skills": ["Python"], "years": 2, "country": "IN",
                                                    "place": "", "education": "", "languages": "", "filters": {}})


async def call(tool: str, **arguments):
    async with Client(server.mcp) as client:
        return (await client.call_tool(tool, arguments)).data


async def test_a_company_job_is_listed_as_official_and_can_be_read():
    found = await call("find_company_jobs", company="Kite Labs")
    assert [job["title"] for job in found["jobs"]] == ["Data Analyst"]
    page = await call("read_job", job_id="J1")
    assert page["trust"] == "official" and "2 years of experience" in page["text"]


async def test_an_unknown_company_says_what_to_try():
    with pytest.raises(ToolError, match="parent company"):
        await call("find_company_jobs", company="Nobody Here")


async def test_a_door_needs_the_job_to_be_read_first():
    await call("find_company_jobs", company="Kite Labs")
    with pytest.raises(ToolError, match="read_job for J1 first"):
        await call("check_door", job_id="J1", why="Looks fine.", requirements=[])

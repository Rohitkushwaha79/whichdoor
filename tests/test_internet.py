"""Tests for the job search tools. A pretend internet answers, so no keys or network are needed."""

import time

import httpx2
import pytest
from fastmcp import Client
from fastmcp.exceptions import ToolError

import internet
import registry
import server
from server import mcp

WEB = [
    {"title": "Data Analyst at Kite", "url": "https://jobs.lever.co/kite/1", "content": "SQL needed"},
    {"title": "1251 Data Analyst Jobs in India", "url": "https://www.shine.com/job-search/data-analyst-jobs", "content": "a list"},
    {"title": "Data Analyst", "url": "https://in.linkedin.com/jobs/view/2", "content": "not read"},
]


def remote_job(title, days_old):
    return {"title": title, "companyName": "Blue River", "applicationLink": f"https://himalayas.app/{days_old}",
            "pubDate": time.time() - days_old * 86400, "description": "<p>Needs <b>Python</b></p>"}


@pytest.fixture(autouse=True)
def pretend_internet(monkeypatch):
    """Replaces the real internet. A test changes `answers` to make something go wrong."""
    answers = {"tavily.com/search": 200, "himalayas.app": 200, "tavily.com/extract": 200}
    asked = []

    def handle(request):
        address = str(request.url)
        asked.append(address)
        part = next(part for part in answers if part in address)
        body = {
            "tavily.com/search": {"results": WEB},
            "himalayas.app": {"jobs": [remote_job("ML Engineer", 2), remote_job("Old Job", 20)]},
            "tavily.com/extract": {"results": []},
        }[part]
        return httpx2.Response(answers[part], json=body)

    monkeypatch.setattr(internet, "client", lambda: httpx2.AsyncClient(transport=httpx2.MockTransport(handle)))
    monkeypatch.setattr(server.session, "jobs", registry.Registry())
    monkeypatch.setattr(server.session, "profile", {"role": "data analyst", "skills": ["SQL"], "years": 2, "country": "IN",
                                                    "place": "", "education": "", "languages": "", "filters": {}})
    monkeypatch.setenv("TAVILY_API_KEY", "test-key")
    return answers, asked


async def call(tool: str, **arguments):
    async with Client(mcp) as client:
        return (await client.call_tool(tool, arguments)).data


async def test_search_joins_both_sources_and_skips_lists_and_blocked_sites():
    result = await call("search_jobs", role="data analyst")
    assert {job["title"] for job in result["jobs"]} == {"Data Analyst at Kite", "ML Engineer", "Old Job"}
    assert "problems" not in result


async def test_posted_week_leaves_out_older_jobs():
    result = await call("search_jobs", role="data analyst", posted="week")
    assert "Old Job" not in [job["title"] for job in result["jobs"]]


async def test_one_failing_service_is_reported_with_the_other_results(pretend_internet):
    pretend_internet[0]["tavily.com/search"] = 401
    result = await call("search_jobs", role="data analyst")
    assert result["count"] == 2
    assert "check it in .env" in result["problems"][0]


async def test_when_both_fail_the_error_says_what_to_do(pretend_internet):
    pretend_internet[0].update({"tavily.com/search": 429, "himalayas.app": 500})
    with pytest.raises(ToolError, match="try again later.*shorter"):
        await call("search_jobs", role="data analyst")


async def test_search_results_have_ids_and_no_links():
    result = await call("search_jobs", role="data analyst")
    assert [job["id"] for job in result["jobs"]] == ["J1", "J2", "J3"]
    assert not any("url" in job for job in result["jobs"])


async def test_a_found_posting_is_read_without_asking_the_internet_again(pretend_internet):
    text = "Needs Python. " * 20
    server.session.jobs.add({"title": "ML Engineer", "url": "https://himalayas.app/2", "source": "himalayas", "text": text},
                            "unconfirmed")
    page = await call("read_job", job_id="J1")
    assert page["text"].startswith("Needs Python.")
    assert pretend_internet[1] == []


async def test_your_filters_beat_what_the_ai_asks_for(pretend_internet):
    server.session.profile["filters"] = {"posted": "week"}
    result = await call("search_jobs", role="data analyst", posted="month")
    assert "Old Job" not in [job["title"] for job in result["jobs"]]


async def test_on_site_work_does_not_ask_the_remote_only_site(pretend_internet):
    server.session.profile["filters"] = {"workplace": "office"}
    await call("search_jobs", role="data analyst")
    assert not any("himalayas" in address for address in pretend_internet[1])


async def test_a_blocked_website_is_not_fetched(pretend_internet):
    with pytest.raises(ToolError, match="paste the job's text"):
        await call("read_job", url="https://www.linkedin.com/jobs/view/1")
    assert pretend_internet[1] == []


async def test_an_unreadable_page_says_to_choose_another():
    with pytest.raises(ToolError, match="Choose another job"):
        await call("read_job", url="https://jobs.lever.co/kite/closed")


def test_a_long_page_keeps_the_part_with_the_requirements():
    page = "Data Analyst at Kite\n" + "About our company. " * 700 + "\nRequirements: 5 years of experience\n" + "Benefits. " * 900
    short = internet.shorten(page)
    assert short.startswith("Data Analyst at Kite")
    assert "Requirements: 5 years of experience" in short
    assert len(short) <= internet.TEXT_LIMIT + 10

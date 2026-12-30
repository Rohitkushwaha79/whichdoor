"""Tests for the company job boards. A pretend internet answers, so no network is needed."""

import asyncio

import httpx2
import pytest

import boards

NO_SMARTRECRUITERS = {"smartrecruiters.com": {"totalFound": 0, "content": []}}


@pytest.fixture
def internet_of(monkeypatch):
    """Answers from a list of address parts. Anything not listed is a 404.

    An answer is data for a 200, a status code, or a function (which may be async, to be slow).
    """
    def setup(routes: dict) -> list[str]:
        asked = []

        async def handle(request):
            address = str(request.url)
            asked.append(address)
            answer = next((value for part, value in routes.items() if part in address), 404)
            if callable(answer):
                answer = answer()
                if asyncio.iscoroutine(answer):
                    answer = await answer
            if isinstance(answer, int):
                return httpx2.Response(answer, json={})
            return httpx2.Response(200, json=answer)

        monkeypatch.setattr(boards, "client", lambda: httpx2.AsyncClient(transport=httpx2.MockTransport(handle)))
        return asked

    return setup


def greenhouse_job(number, title="Data Analyst"):
    return {"id": number, "title": title, "absolute_url": f"https://job-boards.eu.greenhouse.io/acme/jobs/{number}",
            "location": {"name": "Pune, India"}, "first_published": "2026-12-01T00:00:00-05:00",
            "updated_at": "2026-12-20T00:00:00-05:00", "company_name": "Acme"}


def unreachable():
    raise httpx2.ConnectError("network")


async def never_answers():
    await asyncio.sleep(30)


GREENHOUSE = {"greenhouse.io/v1/boards/acme/jobs": {"jobs": [greenhouse_job(1)]}}


# ---------- Finding a board ----------

def test_address_guesses():
    assert [slug for slug, _ in boards.slugs_for("Pine Labs")] == ["pinelabs", "pine-labs"]
    assert [slug for slug, _ in boards.slugs_for("Swiggy Pvt. Ltd.")] == ["swiggy"]
    assert [slug for slug, _ in boards.slugs_for("paytm.com")] == ["paytm"]
    assert [exact for _, exact in boards.slugs_for("Sarvam AI")] == [True, True, False]
    assert boards.slugs_for("!!") == []


async def test_the_board_with_the_most_jobs_wins(internet_of):
    ashby = [{"id": str(n), "title": "T", "jobUrl": f"https://jobs.ashbyhq.com/acme/{n}", "descriptionHtml": "<p>x</p>"}
             for n in (1, 2)]
    internet_of({**GREENHOUSE, "ashbyhq.com": {"jobs": ashby}, **NO_SMARTRECRUITERS})
    board = await boards.find_board("Acme")
    assert (board["source"], board["guessed"], len(board["jobs"])) == ("ashby", False, 2)


async def test_a_failing_system_does_not_hide_a_board_found_elsewhere(internet_of):
    internet_of({**GREENHOUSE, "lever.co": unreachable, **NO_SMARTRECRUITERS})
    board = await boards.find_board("Acme")
    assert board["url"] == "https://job-boards.eu.greenhouse.io/acme"
    assert board["jobs"][0] == {
        "title": "Data Analyst", "company": "Acme", "location": "Pune, India",
        "url": "https://job-boards.eu.greenhouse.io/acme/jobs/1", "source": "greenhouse",
        "date": {"value": "2026-12-01T05:00:00+00:00", "kind": "posted"}, "pay": "", "type": None, "snippet": "",
        "text": None, "ref": "acme/1",
    }


async def test_a_system_that_never_answers_does_not_cost_us_a_board(internet_of, monkeypatch):
    monkeypatch.setattr(boards, "SEARCH_SECONDS", 0.1)
    internet_of({**GREENHOUSE, "lever.co": never_answers, **NO_SMARTRECRUITERS})
    assert (await asyncio.wait_for(boards.find_board("Acme"), 2))["source"] == "greenhouse"


async def test_none_when_nobody_has_a_board_and_an_error_when_some_could_not_be_asked(internet_of, monkeypatch):
    internet_of(NO_SMARTRECRUITERS)
    assert await boards.find_board("Acme") is None

    internet_of({"lever.co": 500, **NO_SMARTRECRUITERS})
    with pytest.raises(boards.BoardError, match="could not be checked.*error 500.*Try once more"):
        await boards.find_board("Acme")

    monkeypatch.setattr(boards, "SEARCH_SECONDS", 0.05)
    internet_of({"lever.co": never_answers, **NO_SMARTRECRUITERS})
    with pytest.raises(boards.BoardError, match="lever did not answer"):
        await boards.find_board("Acme")


async def test_a_slow_first_answer_is_tried_once_more(internet_of):
    calls = []

    def slow_once():
        calls.append(1)
        if len(calls) == 1:
            raise httpx2.ReadTimeout("slow")
        return {"ok": 1}

    internet_of({"a.example": slow_once})
    assert await boards.get_json("https://a.example/") == {"ok": 1}

    internet_of({"a.example": lambda: (_ for _ in ()).throw(httpx2.ReadTimeout("slow"))})
    with pytest.raises(boards.BoardError, match="did not answer in time"):
        await boards.get_json("https://a.example/")


@pytest.mark.parametrize("answer, message", [(429, "too many requests"), (unreachable, "could not be reached")])
async def test_network_errors_say_what_to_do(internet_of, answer, message):
    internet_of({"a.example": answer})
    with pytest.raises(boards.BoardError, match=message):
        await boards.get_json("https://a.example/")


async def test_stop_cancels_the_search(internet_of):
    internet_of({"": never_answers})
    search = asyncio.create_task(boards.find_board("Acme"))
    await asyncio.sleep(0.05)
    search.cancel()
    with pytest.raises(asyncio.CancelledError):
        await search


async def test_a_board_found_through_a_shortened_name_is_marked_as_a_guess(internet_of):
    lever = [{"id": "9", "text": "Analyst", "hostedUrl": "https://jobs.lever.co/scale/9",
              "categories": {"location": "Pune"}}]
    internet_of({"api.lever.co/v0/postings/scale?": lever})
    board = await boards.find_board("Scale AI")
    assert (board["guessed"], board["company"], board["jobs"][0]["company"]) == (True, "scale", "scale")


# ---------- Reading ----------

def test_html_becomes_lines_and_hidden_content_never_comes_out():
    markup = ("<h3>Needs</h3><ul>\n<li><p>3+ years of <b>SQL</b></p></li>\n<li>Excel<br>and R&amp;D</li></ul>"
              "<p>Pay:\n good</p>")
    assert boards.html_text(markup) == "Needs\n\n- 3+ years of SQL\n- Excel\nand R&D\n\nPay: good"
    assert boards.html_text("a<script>alert('<p>x</p>')</script>b<style>p{}</style>c") == "abc"


async def test_greenhouse_escaped_html_is_read_as_text(internet_of):
    internet_of({"/jobs/1": {"content": "&lt;p&gt;3+ years&amp;nbsp;of R&amp;amp;D&lt;/p&gt;"}})
    assert await boards.read_posting({"source": "greenhouse", "ref": "acme/1"}) == "3+ years of R&D"


async def test_lever_text_has_the_requirement_lists_and_the_location_has_the_country(internet_of):
    posting = {
        "id": "a", "text": "Analyst", "hostedUrl": "https://jobs.lever.co/acme/a", "country": "US",
        "createdAt": 1796910160012, "categories": {"location": "Remote", "allLocations": ["Remote"],
                                                   "commitment": "Full Time"},
        "descriptionPlain": "About us", "additionalPlain": "Bye",
        "lists": [{"text": "You need", "content": "<li>SQL</li><li>Excel</li>"}],
        "salaryRange": {"min": 50000, "max": 70000, "currency": "USD", "interval": "per-year-salary"},
    }
    internet_of({"lever.co": [posting], **NO_SMARTRECRUITERS})
    job = (await boards.find_board("Acme"))["jobs"][0]
    assert job["text"] == "About us\n\nYou need\n- SQL\n- Excel\n\nBye"
    assert (job["location"], job["type"]) == ("Remote, United States", "full-time")
    assert job["pay"] == "USD 50,000 to 70,000 per year"
    assert job["date"]["kind"] == "posted"
    assert await boards.read_posting(job) == job["text"]


async def test_ashby_leaves_out_unlisted_jobs_and_reads_one_from_the_board(internet_of):
    jobs = [
        {"id": "1", "title": "Analyst", "location": "Bengaluru", "isRemote": True, "employmentType": "Intern",
         "address": {"postalAddress": {"addressCountry": "India"}}, "descriptionHtml": "<p>SQL</p>",
         "compensation": {"compensationTierSummary": "₹6L"}, "jobUrl": "http://insecure.example/1"},
        {"id": "2", "title": "Hidden", "isListed": False, "jobUrl": "https://jobs.ashbyhq.com/acme/2"},
    ]
    internet_of({"ashbyhq.com": {"jobs": jobs}, **NO_SMARTRECRUITERS})
    [job] = (await boards.find_board("Acme"))["jobs"]
    assert (job["location"], job["type"], job["pay"]) == ("Remote, Bengaluru, India", "internship", "₹6L")
    assert job["url"] == "https://jobs.ashbyhq.com/acme/1"
    assert await boards.read_posting({"source": "ashby", "ref": "acme/1"}) == "SQL"
    with pytest.raises(boards.BoardError, match="no longer on the company's board"):
        await boards.read_posting({"source": "ashby", "ref": "acme/2000"})


async def test_smartrecruiters_reads_every_page_and_joins_the_sections(internet_of):
    def posting(number):
        return {"id": str(number), "name": "T", "company": {"identifier": "ACME", "name": "Acme"},
                "location": {"city": "Pune", "country": "in"}}

    sections = {"qualifications": {"title": "Qualifications", "text": "<p>SQL</p>"},
                "jobDescription": {"title": "Job", "text": "<p>Work</p>"}}
    internet_of({
        "offset=100": {"totalFound": 101, "content": [posting(101)]},
        "postings?limit": {"totalFound": 101, "content": [posting(n) for n in range(100)]},
        "postings/7": {"jobAd": {"sections": sections}},
    })
    board = await boards.find_board("Acme")
    assert len(board["jobs"]) == 101
    assert board["jobs"][7]["url"] == "https://jobs.smartrecruiters.com/ACME/7"
    assert board["jobs"][7]["location"] == "Pune, India"
    assert await boards.read_posting(board["jobs"][7]) == "Job\nWork\n\nQualifications\nSQL"


@pytest.mark.parametrize("job", [
    {"source": "web", "ref": None}, {"source": "lever", "ref": None}, {"source": "lever", "ref": "../x/1"},
])
async def test_a_job_that_cannot_be_opened_says_to_choose_another(internet_of, job):
    asked = internet_of({})
    with pytest.raises(boards.BoardError, match="Choose another job"):
        await boards.read_posting(job)
    assert asked == []


async def test_a_job_that_has_gone_says_to_choose_another(internet_of):
    internet_of({})
    with pytest.raises(boards.BoardError, match="no longer on the company's board"):
        await boards.read_posting({"source": "greenhouse", "ref": "acme/1"})


# ---------- Listing a board ----------

PROFILE = {"role": "Data Analyst", "skills": ["Excel"], "years": 1, "country": "IN", "filters": {}}


def official(**changes):
    return {"title": "Data Analyst", "company": "Acme Pay", "location": "Pune, India",
            "url": "https://boards.example/1", "source": "greenhouse", "date": None, "pay": "", "type": None,
            "snippet": "", "text": None, "ref": "acme/1", **changes}


def board_of(*jobs, company="Acme Pay", guessed=False):
    return {"company": company, "url": "https://boards.example", "source": "greenhouse", "jobs": list(jobs),
            "guessed": guessed}


def test_only_jobs_in_the_users_country_with_the_users_role_first():
    board = board_of(*[official(title="Driver") for _ in range(18)], official(), official(location="Berlin"))
    jobs, info = boards.pick_jobs(board, None, PROFILE)
    assert len(jobs) == 15
    assert jobs[0]["title"] == "Data Analyst"
    assert (info["open_jobs"], info["in_user_country"], info["left_out"]) == (20, 19, 0)
    assert "15 of 19" in info["note"]


def test_it_says_how_many_jobs_exist_elsewhere():
    jobs, info = boards.pick_jobs(board_of(official(location="Berlin"), official(location="Paris")), None, PROFILE)
    assert jobs == []
    assert "in India" in info["note"] and "2 exist elsewhere" in info["note"]
    assert "no open jobs" in boards.pick_jobs(board_of(), None, PROFILE)[1]["note"]


def test_titles_are_filtered_by_the_start_of_words_and_real_titles_are_listed():
    board = board_of(official(title="HTML Developer"), official(title="Senior Data Analysts"))
    jobs, _ = boards.pick_jobs(board, "data analyst", PROFILE)
    assert [job["title"] for job in jobs] == ["Senior Data Analysts"]
    jobs, info = boards.pick_jobs(board, "ML", PROFILE)
    assert jobs == []
    assert "HTML Developer; Senior Data Analysts" in info["note"]


def test_the_users_filters_leave_jobs_out_and_say_so():
    profile = {**PROFILE, "filters": {"level": "entry"}}
    board = board_of(official(title="Senior Data Analyst"), official())
    jobs, info = boards.pick_jobs(board, None, profile)
    assert ([job["title"] for job in jobs], info["left_out"], info["note"]) == (["Data Analyst"], 1, "")

    jobs, info = boards.pick_jobs(board_of(official(title="Senior Data Analyst")), None, profile)
    assert jobs == []
    assert "Entry level" in info["note"] and "remove a filter" in info["note"]


# ---------- Confirming a repost ----------

def repost(**changes):
    return {**official(url="https://www.naukri.com/7", source="web", ref=None),
            "id": "J1", "trust": "unconfirmed", **changes}


def confirm(changes, *on_board, company="Acme Pay"):
    jobs = [official(**{"company": company, **job}) for job in on_board]
    return boards.confirm_repost(repost(**changes), board_of(*jobs, company=company), "IN")


SAME_JOB = {
    "letter case and punctuation": ({"title": "DATA ANALYST!"}, {}),
    "(m/f/d)": ({"title": "Data Analyst (m/f/d)"}, {}),
    "location in the title": ({"title": "Data Analyst - Pune", "location": ""}, {}),
    "word order": ({"title": "Analyst, Data"}, {}),
    "words added by a website": ({"title": "Acme Pay hiring Data Analyst in Pune | Naukri.com"}, {}),
    "unknown company, named in the snippet": ({"company": "", "snippet": "Join Acme Pay today"}, {}),
    "unknown company, named in the text": ({"company": "", "text": "AcmePay is hiring"}, {}),
    "unknown company, named in the link": ({"company": "", "url": "https://www.naukri.com/acme-pay-data-analyst"}, {}),
    "website given as the company": ({"company": "Naukri", "title": "Data Analyst at Acme Pay"}, {}),
    "company with a longer name": ({"company": "AcmePay Technologies Pvt Ltd"}, {}),
    "Sr. and Senior": ({"title": "Sr. Data Analyst"}, {"title": "Senior Data Analyst"}),
    "old and new city names": ({"location": "Bangalore"}, {"location": "Bengaluru, Karnataka, India"}),
    "country only": ({"location": "India"}, {}),
    "both remote": ({"location": "Remote"}, {"location": "Remote - India"}),
}


@pytest.mark.parametrize("changes, on_board", SAME_JOB.values(), ids=SAME_JOB.keys())
def test_confirms(changes, on_board):
    result, why, job = confirm(changes, {"title": "Chef"}, on_board)
    assert result == "confirmed", why
    assert job["url"] == "https://boards.example/1"
    assert job["title"] == on_board.get("title", "Data Analyst")


OTHER_JOB = {
    "a senior version": ({"title": "Senior Data Analyst"}, [{}], "title"),
    "a numbered level": ({"title": "Data Analyst II"}, [{}], "title"),
    "an internship": ({}, [{"title": "Data Analyst Intern"}], "title"),
    "C++ and C#": ({"title": "C++ Developer"}, [{"title": "C# Developer"}], "title"),
    "another city": ({"location": "Mumbai, India"}, [{}], "in Pune, India, not Mumbai"),
    "another city in the title": ({"title": "Data Analyst Mumbai", "location": ""}, [{}], "title"),
    "remote against an office": ({"location": "Remote"}, [{}], "not Remote"),
    "another company": ({"company": "Zeta Bank"}, [{}], "names the company 'Zeta Bank'"),
    "another company in the title": ({"company": "", "title": "Data Analyst - Zeta Bank"}, [{}], "mentions 'Acme Pay'"),
    "an unknown company": ({"company": ""}, [{}], "mentions 'Acme Pay'"),
    "a website given as the company": ({"company": "Naukri"}, [{}], "nothing in it mentions"),
    "abroad, and the repost has no location": ({"location": ""}, [{"location": "Berlin"}], "only in Berlin, outside"),
    "several cities to choose from": ({"location": ""}, [{}, {"location": "Mumbai, India"}], "several places"),
    "only part of a place name": ({"title": "New Business Analyst", "location": "New York"},
                                  [{"title": "Business Analyst", "location": "New York"}], "title"),
}


@pytest.mark.parametrize("changes, on_board, expected", OTHER_JOB.values(), ids=OTHER_JOB.keys())
def test_does_not_confirm(changes, on_board, expected):
    result, why, job = confirm(changes, *on_board)
    assert (result, job) == ("not_found", None)
    assert expected in why
    assert why.endswith("so J1 stays unconfirmed.")


def test_a_company_that_only_starts_with_the_same_letters_is_another_company():
    assert confirm({"company": "Meta"}, {}, company="Metabase")[0] == "not_found"


def test_the_same_page_is_confirmed_whatever_its_tracking_details():
    changes = {"title": "Anything", "url": "https://www.boards.example/1/?utm_source=x"}
    assert confirm(changes, {})[0] == "confirmed"


def test_a_guessed_board_never_confirms():
    page = official()
    result, why, job = boards.confirm_repost(repost(url=page["url"]), board_of(page, guessed=True), "IN")
    assert (result, job) == ("not_found", None)
    assert "might belong to another company" in why


def test_an_official_job_needs_no_search_and_a_pasted_one_cannot_be_compared():
    result, why, job = confirm({"trust": "official"}, {})
    assert (result, job) == ("confirmed", None)
    assert "already comes from" in why

    result, why, job = confirm({"source": "pasted", "url": ""}, {})
    assert (result, job) == ("not_found", None)
    assert "read_job and check_door" in why


def test_the_official_job_gets_the_company_and_place_it_does_not_state():
    board = board_of(official(company="", location=""))
    _, _, job = boards.confirm_repost(repost(), board, "IN")
    assert (job["company"], job["location"]) == ("Acme Pay", "Pune, India")

"""The four filters, with the cases from the extension's filters.test.ts."""

from datetime import datetime, timedelta, timezone

import pytest

from filters import (apply_filters, filter_mismatch, filter_texts, is_remote_place, job_type_of, preferred_city,
                     read_filters, with_filter_words)


def job(**part) -> dict:
    return {"title": "Data Analyst", "company": "Kite", "location": "", "url": "https://kite.example/1",
            "source": "web", "date": None, "type": None, "text": None, **part}


def days_old(days: float) -> dict:
    return {"value": (datetime.now(timezone.utc) - timedelta(days=days)).isoformat(), "kind": "posted"}


def fits(filters: dict, **part) -> bool:
    return filter_mismatch(job(**part), filters) is None


def test_date_only_a_job_known_to_be_older_is_left_out():
    assert [fits({"posted": "day"}, date=days_old(d)) for d in (0.5, 2, 8, 40)] == [True, False, False, False]
    assert [fits({"posted": "week"}, date=days_old(d)) for d in (0.5, 2, 8, 40)] == [True, True, False, False]
    assert [fits({"posted": "month"}, date=days_old(d)) for d in (8, 40)] == [True, False]
    assert fits({"posted": "day"}), "web search has already applied the date"
    assert fits({"posted": "day"}, date={"value": "last Tuesday", "kind": "posted"})


def test_date_can_be_a_plain_day_or_end_in_z():
    now = datetime(2026, 12, 29, tzinfo=timezone.utc).timestamp()
    for value in ("2026-12-01", "2026-12-01T10:00:00Z", "2026-12-01T10:00:00.000Z"):
        assert filter_mismatch(job(date={"value": value, "kind": "updated"}), {"posted": "week"}, now) == "Past week"
    assert filter_mismatch(job(date={"value": "2026-12-28", "kind": "posted"}), {"posted": "week"}, now) is None


def test_workplace_remote_must_be_stated_once_the_text_is_known():
    assert fits({"workplace": "remote"}), "not known yet"
    assert not fits({"workplace": "remote"}, text="Join our Pune office.")
    assert fits({"workplace": "remote"}, text="You can work from home.")
    assert fits({"workplace": "remote"}, source="himalayas")


def test_workplace_office_leaves_out_remote_only_jobs():
    assert not fits({"workplace": "office"}, source="himalayas")
    assert not fits({"workplace": "office"}, location="Remote, India")
    assert fits({"workplace": "office"}, location="Pune, Remote", text="This is a hybrid role.")


def test_job_type_names():
    labels = ["Full Time", "FullTime", "Permanent", "Part Time", "Contractor", "Intern", "Other", None]
    assert [job_type_of(label) for label in labels] == [
        "full-time", "full-time", "full-time", "part-time", "contract", "internship", None, None]


def test_job_type_what_the_source_states_wins_then_the_title_then_the_text():
    assert not fits({"type": "internship"}, type="full-time", text="Work with our interns")
    assert not fits({"type": "full-time"}, title="Data Analyst Intern")
    assert fits({"type": "internship"}, title="Data Analyst Intern")
    assert not fits({"type": "internship"}, text="International company, internal tools.")
    assert fits({"type": "internship"}, text="A six-month internship.")
    assert fits({"type": "full-time"}, text="We are a small team."), "full-time is rarely said"


def test_level_clear_titles_decide():
    assert not fits({"level": "entry"}, title="Senior Data Analyst")
    assert fits({"level": "entry"}, title="Lead Generation Executive")
    assert not fits({"level": "mid"}, title="Junior Analyst")
    assert not fits({"level": "senior"}, title="Graduate Trainee")


def test_himalayas_filters_type_and_level_itself():
    assert fits({"level": "entry"}, source="himalayas", title="Senior Data Analyst")


def test_pasted_jobs_are_always_checked():
    assert filter_mismatch(job(source="pasted", title="Senior Intern"), {"level": "entry", "type": "contract"}) is None


def test_the_first_filter_a_job_fails_is_named():
    old = job(title="Senior Analyst", date=days_old(40))
    assert filter_mismatch(old, {"level": "entry", "posted": "week"}) == "Past week"
    assert filter_mismatch(old, {"level": "entry"}) == "Entry level"
    assert filter_mismatch(old, {}) is None


@pytest.mark.parametrize("value", [{"posted": ""}, {"posted": "any"}, {"posted": ["week"]}, "week", None])
def test_nothing_known_means_no_filters(value):
    assert read_filters(value) == {}


def test_saved_filters_are_read_with_care():
    assert read_filters({"posted": "week", "level": "boss", "type": "toString", "extra": 1}) == {"posted": "week"}
    assert filter_texts({"level": "entry", "posted": "day"}) == ["Past 24 hours", "Entry level"]


def test_apply_filters_counts_what_it_leaves_out():
    fitting, left_out = apply_filters([job(), job(title="Senior Analyst")], {"level": "entry"})
    assert [one["title"] for one in fitting] == ["Data Analyst"]
    assert left_out == 1


def test_web_searches_get_the_filters_as_words_without_repeats():
    filters = {"workplace": "remote", "type": "part-time", "level": "entry"}
    assert with_filter_words("data analyst Pune", filters) == "data analyst Pune remote part time fresher"
    filters = {"workplace": "remote", "type": "internship", "level": "entry"}
    assert with_filter_words("remote analyst internship", filters) == "remote analyst internship"
    assert with_filter_words("analyst", {"type": "full-time", "level": "senior"}) == "analyst senior"


def test_preferred_city_is_none_when_only_remote_work_is_wanted():
    assert preferred_city({"place": "Pune"}) == "Pune"
    assert preferred_city({"place": "Pune", "filters": {"workplace": "remote"}}) is None
    assert preferred_city({"place": "Remote, India"}) is None
    assert preferred_city({"place": ""}) is None
    assert is_remote_place("WFH") and is_remote_place("Anywhere") and not is_remote_place("Pune, remote")

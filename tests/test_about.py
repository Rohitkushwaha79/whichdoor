"""The profile: what the form may hold, and how it is saved. Nothing here touches data/."""

import json

import pytest

import about

FORM = {"role": " Data analyst ", "skills": "Python, Excel; python\nSQL", "years": "1.5", "country": "IN",
        "place": "Pune", "education": "BSc Statistics", "languages": "English, Hindi",
        "posted": "week", "workplace": "any", "type": "any", "level": "entry"}


@pytest.fixture(autouse=True)
def profile_file(tmp_path, monkeypatch):
    monkeypatch.setattr(about, "FILE", tmp_path / "data" / "profile.json")
    return about.FILE


def test_split_skills_drops_repeats_and_blanks():
    assert about.split_skills(" Python, excel;SQL\npython,, ") == ["Python", "excel", "SQL"]
    assert about.split_skills("") == []


def test_countries_are_sorted_by_name():
    assert len(about.COUNTRIES) == 75
    assert about.COUNTRIES["IN"] == "India"
    names = list(about.COUNTRIES.values())
    assert names == sorted(names, key=str.lower)


def test_a_good_form_becomes_a_profile():
    profile, errors = about.check_profile(FORM)
    assert errors == {}
    assert profile == {"role": "Data analyst", "skills": ["Python", "Excel", "SQL"], "years": 1.5, "country": "IN",
                       "place": "Pune", "education": "BSc Statistics", "languages": "English, Hindi",
                       "filters": {"posted": "week", "level": "entry"}}


def test_an_empty_form_says_what_is_missing():
    profile, errors = about.check_profile({})
    assert profile is None
    assert errors == {"role": "Enter the job you want, such as Data analyst.",
                      "skills": "Enter at least one skill.",
                      "years": "Enter a number from 0 to 50. 0 is fine."}


@pytest.mark.parametrize("years", ["", "-1", "51", "two", "nan", "inf", None, True])
def test_years_must_be_from_0_to_50(years):
    profile, errors = about.check_profile({**FORM, "years": years})
    assert profile is None and list(errors) == ["years"]


@pytest.mark.parametrize("years", ["0", "50", 3])
def test_years_at_the_edges_and_as_a_number(years):
    profile, _ = about.check_profile({**FORM, "years": years})
    assert profile["years"] == float(years)


def test_an_unknown_country_code_is_kept_and_nonsense_is_not():
    assert about.check_profile({**FORM, "country": "bh"})[0]["country"] == "BH"
    assert about.check_profile({**FORM, "country": "India"})[0]["country"] == "IN"


def test_the_form_comes_back_as_it_was_saved():
    profile, _ = about.check_profile(FORM)
    form = about.to_form(profile)
    assert form == {**FORM, "role": "Data analyst", "skills": "Python, Excel, SQL"}
    assert about.check_profile(form)[0] == profile


def test_no_profile_gives_an_empty_form():
    form = about.to_form(None)
    assert set(form) == set(about.EXAMPLE)
    assert form["country"] == "IN" and form["years"] == "" and form["posted"] == "any"


def test_the_example_can_be_searched_with():
    profile, errors = about.check_profile(about.EXAMPLE)
    assert errors == {} and profile["filters"] == {}
    assert about.to_form(profile) == about.EXAMPLE


def test_save_then_load(profile_file):
    assert about.load_profile() is None
    profile, _ = about.check_profile(FORM)
    about.save_profile(profile)
    assert about.load_profile() == profile
    assert [path.name for path in profile_file.parent.iterdir()] == ["profile.json"]  # no draft left behind


@pytest.mark.parametrize("saved", ["", "{broken", "[]", "null", "{}", '{"skills": "Python", "years": 1}',
                                   '{"skills": [], "years": "1"}', '{"skills": [], "years": NaN}'])
def test_a_damaged_file_counts_as_no_profile(profile_file, saved):
    profile_file.parent.mkdir()
    profile_file.write_text(saved, encoding="utf-8")
    assert about.load_profile() is None


def test_saved_values_are_read_with_care(profile_file):
    profile_file.parent.mkdir()
    profile_file.write_text(json.dumps({"skills": ["Excel", 5], "years": 2, "filters": {"posted": "year"}}))
    assert about.load_profile() == {"role": "", "skills": ["Excel"], "years": 2.0, "country": "IN", "place": "",
                                    "education": "", "languages": "", "filters": {}}


def test_profile_lines_say_who_the_user_is():
    profile, _ = about.check_profile({**FORM, "years": "1", "posted": "week", "workplace": "remote", "level": "any"})
    lines = about.profile_lines(profile).split("\n")
    assert lines[:8] == ["My profile:", "- Skills: Python, Excel, SQL", "- Experience: 1 year",
                         "- Target role: Data analyst", "- Country: IN", "- Preferred place: Pune",
                         "- Education: BSc Statistics", "- Languages: English, Hindi"]
    assert lines[8].startswith("- Filters: Past week, Remote. The tools already apply these")


def test_profile_lines_name_filters_only_when_there_are_some():
    bare = {"role": "", "skills": [], "years": 0.0, "country": "IN", "place": "", "education": "",
            "languages": "", "filters": {}}
    assert about.profile_lines(bare) == ("My profile:\n- Skills: none given\n- Experience: 0 years\n"
                                         "- Target role: not given\n- Country: IN\n- Education: not given\n"
                                         "- Languages: not given, but reads and writes English")

"""Tests for the location rules: which jobs someone in a country could take."""

import pytest

from places import country_name, is_in_country, names_country

IN_INDIA = ["Bengaluru-VTP, India", "Noida, Uttar Pradesh", "Bangalore", "Remote", "Remote, worldwide",
            "Anywhere in the world", "", "IN-Remote", "London; Pune", "Remote - APAC", "Hyderabad, Telangana",
            "Remote (Hybrid)", "Mumbai", "PUNE", "IN"]
NOT_IN_INDIA = ["Remote - Germany", "US-Remote", "San Francisco, CA", "Gary, IN", "Indianapolis, Indiana",
                "Hyderabad, Sindh, Pakistan", "Jobs in Berlin", "Remote - Southeast Asia",
                "San Francisco, Seattle, Remote", "US"]


@pytest.mark.parametrize("place", IN_INDIA)
def test_a_place_that_suits_india(place):
    assert is_in_country(place, "IN")


@pytest.mark.parametrize("place", NOT_IN_INDIA)
def test_a_place_that_does_not_suit_india(place):
    assert not is_in_country(place, "IN")


@pytest.mark.parametrize("place, country, expected", [
    ("Berlin, Germany", "DE", True), ("DE - Berlin", "de", True), ("US-NYC", "US", True), ("London, UK", "GB", True),
    ("San Francisco, CA", "CA", False), ("Pune, India", "DE", False), ("Istanbul, Turkey", "TR", True),
])
def test_other_countries_work_by_name_and_code(place, country, expected):
    assert is_in_country(place, country) is expected


def test_remote_alone_does_not_name_a_country():
    assert not names_country("Remote", "IN")
    assert names_country("Remote, India", "IN")


def test_an_unknown_code_stays_as_it_is():
    assert country_name("in") == "India"
    assert country_name("XX") == "XX"

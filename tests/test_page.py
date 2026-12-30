"""Tests for the screen. They read the description Prefab builds, so they need no browser and no server.

How it behaves in a browser (upload, refresh every second, cards) was tried by hand; these tests guard
the names and addresses that would otherwise break without any error.
"""

import json
import re

import about
import page
from filters import FILTER_CHOICES

WEB_TEXT = "{{ 6 * 7 }} Analyst"

# The shape of GET /api/state.
STATE = {
    "setup": [], "running": False, "status": "", "clock": "", "question": None,
    "counts": {"open": 1, "closed": 0, "unsure": 0, "checked": "1 job checked"},
    "cards": [{"job_id": "J1", "heading": "Open to you", "group": "Open to you", "verdict": "open", "word": "Open", "title": WEB_TEXT,
               "place": "Kite", "why": "", "quote": "", "blockers": [], "met": [], "met_summary": "", "facts": "",
               "link": "", "source": "", "know_label": ""}],
    "pager": {"door": "all", "page": 1, "pages": 1, "previous": 0, "next": 2, "all": 1, "text": "1 to 1 of 1"},
    "steps": [], "summary": {"title": "", "text": ""}, "outcome": {"text": "", "kind": "note"},
    "can_more": False, "can_whatif": False, "runs": [], "run_id": "", "saved": [], "screen_version": 0, "pasted": [],
}


def built(form: dict | None = None) -> dict:
    return page.build_page(about.to_form(form), STATE).to_json()


def nodes(value):
    """Every dict in the description, however deep."""
    if isinstance(value, dict):
        yield value
        value = list(value.values())
    if isinstance(value, list):
        for item in value:
            yield from nodes(item)


def actions(app: dict, kind: str) -> list[dict]:
    return [node for node in nodes(app) if node.get("action") == kind]


def of_type(app: dict, kind: str) -> list[dict]:
    return [node for node in nodes(app) if node.get("type") == kind]


def templates(app: dict) -> list[str]:
    """The inside of every {{ }} on the screen, plus the lists that ForEach walks."""
    found = []
    for node in nodes(app["view"]):
        for name, value in node.items():
            if name == "key" and node.get("type") == "ForEach":
                found.append(value)
            elif isinstance(value, str):
                found += re.findall(r"\{\{(.*?)\}\}", value)
    return found


def names_used(expression: str) -> list[str]:
    without_words = re.sub(r"'[^']*'|\"[^\"]*\"", "", expression)
    return [name for name in re.findall(r"(?<![\w.])[$A-Za-z_][\w$.]*", without_words)
            if name not in ("true", "false", "null")]


def test_the_boxes_start_with_your_saved_profile():
    profile = {"role": "Data analyst", "skills": ["Python", "SQL"], "years": 2, "country": "DE",
               "filters": {"posted": "week"}}
    state = built(profile)["state"]
    assert state["role"] == "Data analyst"
    assert state["skills"] == "Python, SQL"
    assert (state["country"], state["posted"], state["level"]) == ("DE", "week", "any")


def test_every_field_of_the_form_has_a_box():
    app = built()
    boxes = {node["name"] for kind in ("Input", "Textarea", "Select") for node in of_type(app, kind)}
    assert set(about.to_form(None)) <= boxes


def test_the_choices_are_the_ones_the_app_knows():
    selects = {node["name"]: [option["value"] for option in node["children"]] for node in of_type(built(), "Select")}
    assert selects["country"] == list(about.COUNTRIES)
    for name, choices in FILTER_CHOICES.items():
        assert selects[name] == ["any", *choices]


def test_the_page_asks_every_second_and_never_touches_what_you_type():
    every_second = [node for node in actions(built(), "setInterval") if node["duration"] == 1000]
    assert len(every_second) == 1
    tick = every_second[0]["onTick"]
    assert (tick["url"], tick["method"]) == ("/api/state", "GET")
    assert {step["key"] for step in tick["onSuccess"]} == {"s", "offline"}


def test_every_request_of_the_contract_has_a_button():
    used = {node["url"] for node in actions(built(), "fetch")}
    assert used == {"/api/state", "/api/resume", "/api/pasted", "/api/pasted/remove", "/api/runs",
                    "/api/runs/stop", "/api/runs/open", "/api/approvals", "/api/tracker", "/api/clear", "/api/view"}
    text = json.dumps(built())
    assert "/api/runs/{{ s.run_id }}/log.md" in text and "/screen?v={{ s.screen_version }}" in text


def test_a_run_is_sent_with_the_whole_form():
    bodies = [node["body"] for node in actions(built(), "fetch") if node["url"] == "/api/runs"]
    assert {body["kind"] for body in bodies} == {"search", "whatif", "know", "more", "request"}
    for body in bodies:
        assert set(body) == {"kind", "form", "text", "job_id"}
        assert body["form"] == {name: "{{ %s }}" % name for name in about.to_form(None)}


def test_the_resume_is_sent_as_the_drop_area_read_it():
    [zone] = of_type(built(), "DropZone")
    upload = [step for step in zone["onChange"] if step["action"] == "fetch"]
    assert [(step["url"], step["body"]) for step in upload] == [("/api/resume", {"files": "{{ $event }}"})]
    assert zone["maxSize"] == 5 * 1024 * 1024


def test_saved_jobs_change_only_through_the_server():
    bodies = [node["body"] for node in actions(built(), "fetch") if node["url"] == "/api/tracker"]
    assert {body["action"] for body in bodies} == {"save", "update", "delete"}


def test_text_from_the_web_stays_in_the_data():
    """A title is data. If it were written into the layout, Prefab would run what is between its braces."""
    app = built()
    assert WEB_TEXT not in json.dumps(app["view"])
    assert app["state"]["s"]["cards"][0]["title"] == WEB_TEXT


def test_every_template_names_something_that_exists():
    """Prefab shows "{{ typo }}" as it is on the screen, with no error."""
    app = built()
    known = set(app["state"]) | {"$event", "$result", "$item", "$index"}
    known |= {name for node in nodes(app) for name in node.get("let") or {}}
    for expression in templates(app):
        for name in names_used(expression):
            assert name.split(".")[0] in known, expression
            if name.startswith("s."):
                assert name.split(".")[1] in STATE, expression


def test_every_key_that_is_set_has_a_starting_value():
    app = built()
    assert {node["key"] for node in actions(app, "setState")} <= set(app["state"])


def test_the_page_is_self_contained():
    html = page.build_page(about.to_form(None), STATE).html(renderer_mode="bundled")
    assert "<title>WhichDoor</title>" in html
    assert 'id="prefab:initial-data"' in html

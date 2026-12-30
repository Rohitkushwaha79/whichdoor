"""Keeps every test away from your real saved jobs, profile and keys."""

import pytest

import about
import internet  # loads .env, so the keys are removed after it
import gemini
import runs
import tracker


@pytest.fixture(autouse=True)
def private_data(tmp_path, monkeypatch):
    monkeypatch.setattr(runs, "DATA", tmp_path / "data")
    monkeypatch.setattr(about, "FILE", tmp_path / "data" / "profile.json")
    monkeypatch.setattr(tracker, "FILE", tmp_path / "data" / "jobs.json")
    monkeypatch.delenv("TAVILY_API_KEY", raising=False)
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)

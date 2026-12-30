"""Talks to Gemini. One call sends the whole conversation so far and gets back the next steps."""

import asyncio
import os
import re
from pathlib import Path

import httpx2
from dotenv import load_dotenv

load_dotenv(Path(__file__).resolve().parent / ".env")

URL = "https://generativelanguage.googleapis.com/v1beta/interactions"
MODELS = ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite"]  # the second is the backup
BUSY = (429, 500, 502, 503, 504)  # worth trying again


class ModelError(Exception):
    """Gemini could not answer. The message is for the user."""


class Gemini:
    def __init__(self, notify=print):
        self.models = list(MODELS)
        self.notify = notify

    async def ask(self, instructions: str, history: list[dict], tools: list[dict]) -> list[dict]:
        key = os.getenv("GEMINI_API_KEY")
        if not key:
            raise ModelError("Add GEMINI_API_KEY to .env. A free key: https://aistudio.google.com/apikey")

        for attempt in range(1, 5):
            body = {
                "model": self.models[0],
                "system_instruction": instructions,
                "input": history,
                "tools": tools,
                "store": False,  # Google does not keep the conversation
                "generation_config": {"thinking_level": "low"},
            }
            try:
                async with httpx2.AsyncClient(timeout=60) as http:
                    response = await http.post(URL, json=body, headers={"x-goog-api-key": key, "api-revision": "2026-05-20"})
            except httpx2.HTTPError:
                self.notify("Could not reach Gemini. Trying again.")
                await asyncio.sleep(3)
                continue

            if response.status_code == 200:
                return without_empty_text(response.json().get("steps") or [])
            if response.status_code not in BUSY:
                raise ModelError(f"Gemini refused the request ({response.status_code}): {response.text[:300]}")

            self.models.reverse()  # try the other model
            self.notify(f"Gemini is busy or at its free limit ({response.status_code}). Trying {self.models[0]}.")
            if attempt >= 2:  # both have been tried, so wait as long as Google asks
                asked = re.search(r"retry in ([\d.]+)\s*s", response.text, re.I)
                await asyncio.sleep(min(float(asked.group(1)) + 1 if asked else 10, 60))

        raise ModelError("Gemini did not answer. Wait a minute and run again.")


def without_empty_text(steps: list[dict]) -> list[dict]:
    """Gemini sometimes sends an empty piece of text, and then refuses to take it back."""
    kept = []
    for step in steps:
        if step.get("type") == "model_output" and "content" in step:
            content = [part for part in step["content"] if part.get("type") != "text" or part.get("text")]
            if not content:
                continue
            step = {**step, "content": content}
        kept.append(step)
    return kept

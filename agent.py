"""The agent: you ask once, and the AI picks tools on the MCP server until the job is done.

Run:  python agent.py "Find computer vision jobs in India and show me the dashboard"
      python agent.py --read-only "..."    nothing saved can be added, changed or deleted
"""

import asyncio
import json
import sys
import time
from pathlib import Path

from fastmcp import Client
from fastmcp.client.elicitation import ElicitResult
from fastmcp.client.transports import PythonStdioTransport

import about
import prompts
from client import open_screen
from gemini import Gemini, ModelError

HERE = Path(__file__).resolve().parent
PROFILE = HERE / "data" / "profile.txt"  # used until you fill the web app's form
MAX_TURNS = 14  # calls to the AI, so a confused run cannot go on for ever
TIME_LIMIT = 240  # seconds for one run
WRAP_UP_AT = 0.85  # after this share of the time, the AI is asked to finish
TOOL_TIMEOUT = 30
ASKS_THE_USER = ("update_job", "delete_job")  # these wait for you, so they get no time limit
FINISH_SOON = ("You have one more reply that can use tools. Record verdicts for the postings you have read and "
               "call count_doors now. Do not start new searches.")
FINISH_NOW = "Do not call any more tools. Write the final summary now, using only the results above."
EMPTY_REPLY = "Your last reply was empty. Call the tools you need next, or write the final summary."


def text_step(text: str) -> dict:
    return {"type": "user_input", "content": [{"type": "text", "text": text}]}


async def ask_in_terminal(message, response_type, params, context) -> ElicitResult:
    """Called when a tool wants the user's yes. The AI never sees this question and cannot answer it."""
    try:
        reply = await asyncio.to_thread(input, f"\n?? {message} [y/N] ")
    except EOFError:  # nobody is there to answer
        reply = ""
    if reply.strip().lower() in ("y", "yes"):
        return ElicitResult(action="accept", content={"approve": True})
    return ElicitResult(action="decline")


def shorten(text: str, limit: int = 200) -> str:
    text = " ".join(text.split())
    return text if len(text) <= limit else text[:limit] + " ..."


async def run(request: str, profile: str, model, client: Client, show=print, open_screen=open_screen,
              instructions: str = prompts.ASK, on_step=None, unfinished=None, report: dict | None = None) -> str:
    """The loop: ask the AI, run the tools it asks for, add the results to the history, and repeat.

    on_step is told about each tool call when it starts and again when it ends. unfinished() says what
    is still left to do, if anything. report receives how the run ended.
    """
    tools = [{"type": "function", "name": tool.name, "description": tool.description, "parameters": tool.input_schema}
             for tool in await client.list_tools()]
    # The whole conversation. Every call to the AI sends all of it.
    history = [text_step(f"About me:\n{profile}\n\nMy request: {request}" if profile else request)]
    report = {} if report is None else report
    report.update(ended="finished", problem="")
    started, number, empty_replies, reminded = time.monotonic(), 0, 0, False

    for turn in range(1, MAX_TURNS + 1):
        must_finish = turn == MAX_TURNS or time.monotonic() - started > TIME_LIMIT * WRAP_UP_AT
        if must_finish:
            history.append(text_step(FINISH_NOW))
        elif turn == MAX_TURNS - 1:
            history.append(text_step(FINISH_SOON))

        steps = await model.ask(instructions, history, tools)
        history += steps
        words = "".join(part.get("text", "") for step in steps if step.get("type") == "model_output" for part in step.get("content", []))
        calls = [step for step in steps if step.get("type") == "function_call"]

        if must_finish:
            limit = f"{MAX_TURNS} AI calls" if turn == MAX_TURNS else "time"
            report.update(ended="limit", problem=f"This run reached its limit of {limit}, so some jobs may not be checked.")
            return words if words and not calls else f"Stopped after {turn} steps without finishing."
        if not calls:  # no tool calls means this is the answer
            left = unfinished() if unfinished and words and not reminded and turn <= MAX_TURNS - 3 else None
            if left:  # small models sometimes finish too early, so they are reminded once
                reminded = True
                history.append(text_step(left))
                continue
            if words:
                return words
            empty_replies += 1
            if empty_replies > 1:
                report.update(ended="error", problem="The AI gave an empty answer twice.")
                return report["problem"]
            history.append(text_step(EMPTY_REPLY))
            continue
        empty_replies = 0

        show(f"\n--- Step {turn} ---")
        if words:
            show(words)
        for call in calls:
            name, arguments = call["name"], dict(call.get("arguments") or {})
            number += 1
            why = str(arguments.get("why") or words)
            step = {"n": number, "why": why, "tool": name, "ok": None, "result": None, "ms": 0,
                    "input": {key: value for key, value in arguments.items() if key != "why"}}
            show(f"-> {name} {shorten(json.dumps(step['input'], ensure_ascii=False))}")
            if on_step:
                on_step(step)
            begun = time.monotonic()
            try:
                result = await client.call_tool(name, arguments, raise_on_error=False,
                                                timeout=None if name in ASKS_THE_USER else TOOL_TIMEOUT)
                answer, failed = result.content[0].text, result.is_error
                screen = result.structured_content
            except Exception as error:  # such as a tool that does not exist, or one that took too long
                answer, failed, screen = f"The call failed: {error}. Try something else.", True, None
            show(f"<- {'ERROR: ' if failed else ''}{shorten(answer)}")
            if on_step:
                on_step({**step, "ok": not failed, "result": answer, "ms": int((time.monotonic() - begun) * 1000)})
            if not failed and screen and "$prefab" in screen:  # the tool returned a screen
                open_screen(screen)
            history.append({"type": "function_result", "call_id": call["id"], "name": name,
                            "result": [{"type": "text", "text": answer}]})

    return f"Stopped after {MAX_TURNS} steps without finishing."  # not reached: the last turn must finish


async def main() -> None:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    profile = about.load_profile()
    if profile:
        about_you = about.profile_lines(profile)
    elif PROFILE.exists():
        about_you = PROFILE.read_text(encoding="utf-8")
    else:
        sys.exit("First tell the app about yourself: run python app.py and fill the form.")
    words = [word for word in sys.argv[1:] if word != "--read-only"]
    server_options = ["--read-only"] if "--read-only" in sys.argv else []
    request = " ".join(words) or input("What do you want? ")

    server = PythonStdioTransport(HERE / "server.py", args=server_options)
    async with Client(server, elicitation_handler=ask_in_terminal) as client:
        try:
            answer = await run(request, about_you, Gemini(), client)
        except ModelError as error:
            sys.exit(str(error))
    print(f"\n=== Done ===\n{answer}")


if __name__ == "__main__":
    asyncio.run(main())

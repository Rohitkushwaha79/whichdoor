"""Who may change the tracker: nobody in read-only mode, and otherwise only after the user says yes."""

from fastmcp import Context
from fastmcp.exceptions import ToolError
from mcp_types import ElicitRequest, ElicitRequestFormParams, InputRequiredResult

READ_ONLY = False  # server.py sets this when it is started with --read-only

YES_OR_NO = {"type": "object", "properties": {"approve": {"type": "boolean", "title": "Yes, do it"}}, "required": ["approve"]}


def check_write_access() -> None:
    if READ_ONLY:
        raise ToolError("This session is read-only, so nothing was changed. Do not try again. "
                        "Tell the user to run without --read-only, then end with a short summary.")


def ask_user(ctx: Context, question: str) -> InputRequiredResult | None:
    """Returns None once the user has said yes. Before that, returns the question for the tool to send back.

    MCP asks in two rounds: the tool answers "I need an input first", the app asks the user,
    and then it calls the tool again with the reply.
    """
    reply = (ctx.input_responses or {}).get("approve")
    if reply is None:
        question = " ".join(question.split())[:300]  # job titles come from the web, so keep them on one short line
        form = ElicitRequestFormParams(message=question, requested_schema=YES_OR_NO)
        return InputRequiredResult(input_requests={"approve": ElicitRequest(params=form)})
    if reply.action != "accept" or not (reply.content or {}).get("approve"):
        raise ToolError("The user said no, so nothing was changed. Do not try again. "
                        "Do only what else was asked, or end with a short summary.")
    return None

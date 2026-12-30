"""Opens your dashboard: asks the server over MCP, and shows the screen it returns in your browser."""

import asyncio
import webbrowser
from pathlib import Path

from fastmcp import Client
from prefab_ui.app import PrefabApp

HERE = Path(__file__).resolve().parent
PAGE = HERE / "data" / "screen.html"


async def main() -> None:
    # 1. Start server.py and connect to it. This is the MCP part.
    async with Client(HERE / "server.py") as client:
        tools = await client.list_tools()
        print("Tools on the server:", [tool.name for tool in tools])
        result = await client.call_tool("show_dashboard")
    print(result.content[0].text)

    # 2. The result also describes a screen. Show it.
    open_screen(result.structured_content)


def open_screen(screen: dict) -> None:
    """Turns a tool's description of a screen into a web page, and opens it."""
    app = PrefabApp.from_json(screen)
    app.title = "WhichDoor"
    # "bundled" puts Prefab's drawing code inside the page, so it works without internet.
    page = app.html(renderer_mode="bundled")
    PAGE.parent.mkdir(exist_ok=True)
    PAGE.write_text(page, encoding="utf-8")
    webbrowser.open(PAGE.as_uri())
    print("Screen saved to", PAGE)


if __name__ == "__main__":
    asyncio.run(main())

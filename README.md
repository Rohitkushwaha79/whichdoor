# WhichDoor

**Which jobs can I get today, and what exactly blocks me from the rest?**

This branch rebuilds WhichDoor in Python: a local MCP server with job search, a job tracker saved in a file, and a Prefab dashboard, used by a small agent. It is work in progress.

The finished Chrome extension is at [v1.0.0](https://github.com/Rohitkushwaha79/whichdoor/tree/v1.0.0).

## Setup

Needs Python 3.13. In PowerShell:

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
Copy-Item .env.example .env
```

Then add your keys to `.env`.

Before each commit, check that no key is about to be shared:

```powershell
python scripts/check_secrets.py
```

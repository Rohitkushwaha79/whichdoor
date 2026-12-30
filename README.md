# WhichDoor

**Which jobs can I get today, and what exactly blocks me from the rest?**

WhichDoor is a local web app in Python. An AI agent searches live jobs through an MCP server, reads each posting, and shows which jobs you can get today, with the line that blocks you from the rest. Every quoted line is checked against the posting by code.

The earlier Chrome extension is at [v1.0.0](https://github.com/Rohitkushwaha79/whichdoor/tree/v1.0.0).

## Setup

Needs Python 3.13. In PowerShell:

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
Copy-Item .env.example .env
```

Then add your keys to `.env`.

## Run the app

```powershell
python app.py
```

It opens http://127.0.0.1:8000 in your browser. Only this computer can reach it. Stop it with Ctrl+C.

1. Drop your resume to fill the form, or type your details. Check them.
2. Choose filters: date posted, workplace, job type and level.
3. Press **Find my doors** and watch each step. **Stop** ends the search and keeps what was checked.
4. Read the quoted line on each closed job. Use **I know this**, **What if I...** and **Check more jobs**.

**What leaves your computer:** Gemini receives your resume text once (without your name, email, phone number and links), then your profile, your requests and the job pages. On the free tier Google may use this content. Tavily and the job sites receive the role, city, country and company names. Your resume file is not saved.

## Run the agent in the terminal

```powershell
python agent.py "Find computer vision jobs in India, check which ones I can get, save the ones you read to my tracker with what blocks me, and show me the dashboard."
```

It uses the profile you saved in the app. Every tool call and result is printed, and the dashboard opens in your browser.

## How the code is laid out

| File | What it does |
|---|---|
| `app.py`, `page.py`, `views.py` | Web server, screen, and what the screen shows |
| `theme.py`, `logo.svg` | Colours (light and dark), layout rules, and the logo |
| `agent.py`, `prompts.py`, `gemini.py` | The agent loop and what the AI is told |
| `server.py` | The MCP tools |
| `internet.py`, `boards.py`, `places.py` | Web search, company job boards, countries |
| `doors.py`, `posting_lines.py` | Quote checks and verdict rules |
| `filters.py`, `about.py`, `resume.py`, `redact.py` | Filters, profile, resume, removing personal details |
| `registry.py`, `runs.py`, `tracker.py` | Jobs of a search, past searches, saved jobs |
| `permissions.py`, `dashboard.py` | Asking you first, and the MCP dashboard |

## Safety

- **You are asked before anything saved is changed or deleted.** The question comes from the server, so the AI cannot answer it.
- **Read-only mode** refuses every change to saved jobs: `python app.py --read-only` or `python agent.py --read-only "..."`
- **An app that cannot ask changes nothing.**
- **Errors say what to do next**, for example: "This page could not be read, and may be closed. Choose another job from search_jobs."
- **Job pages are treated as information, not instructions.**
- **Clear my data** in the app deletes the `data` folder, after asking. Your keys stay.

## Run single tools

```powershell
python client.py
```

opens the dashboard of your saved jobs. The tools can be called one by one:

```powershell
fastmcp call server.py search_jobs role="computer vision engineer" city=Pune
fastmcp call server.py read_job url="PASTE_A_JOB_LINK"
fastmcp call server.py save_job title="Data Analyst" company="Kite Labs" door=open
fastmcp call server.py list_jobs
```

Everything you save goes to `data/`, which git ignores.

## Test

The tests call the tools over MCP, with no AI and no keys:

```powershell
pytest
```

Before each commit, check that no key is about to be shared:

```powershell
python scripts/check_secrets.py
```

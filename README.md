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
5. Narrow the list with **All**, **Open**, **Closed** or **Not sure**, and move through it page by page.

**What leaves your computer:** Gemini receives your resume text once (without your name, email, phone number and links), then your profile, your requests and the job pages. On the free tier Google may use this content. Tavily and the job sites receive the role, city, country and company names. Your resume file is not saved.

## How it works

```mermaid
flowchart TB
    you([You])
    subgraph local["Your computer"]
        direction TB
        page["Browser page<br/>page.py, theme.py"]
        app["Web server<br/>app.py, views.py"]
        agent["Agent loop<br/>agent.py, prompts.py"]
        server["MCP server, the tools<br/>server.py"]
        rules["Verdict rules<br/>doors.py, posting_lines.py"]
        search["Job sources<br/>internet.py, boards.py, filters.py"]
        files[("data folder<br/>profile, saved jobs, past searches")]
    end
    gemini["Gemini<br/>the AI model"]
    web["Tavily, Himalayas,<br/>company job boards"]

    you --> page
    page -- "asks for /api/state every second,<br/>sends your clicks" --> app
    app -- "starts a run" --> agent
    agent -- "history and tool list" --> gemini
    gemini -- "which tool to call" --> agent
    agent -- "MCP over stdio" --> server
    server --> search --> web
    server --> rules
    server <--> files
    app <--> files
    server -. "needs your yes before changing<br/>or deleting a saved job" .-> app

```

### What happens when you press Find my doors

```mermaid
sequenceDiagram
    actor You
    participant Page as Browser page
    participant App as app.py
    participant Agent as agent.py
    participant AI as Gemini
    participant Server as server.py

    You->>Page: Find my doors
    Page->>App: POST /api/runs with your form
    App->>App: Check the form, save the profile, make a run folder
    App->>Server: Start it for this run
    App->>Agent: Run with your profile
    loop Until the AI stops asking for tools, or a limit is reached
        Agent->>AI: Everything so far, and the list of tools
        AI-->>Agent: Call a tool, with a short reason
        Agent->>Server: search_jobs, read_job, check_door or count_doors
        Server-->>Agent: Result, or an error saying what to do next
        Agent-->>App: Record the step
        Page->>App: GET /api/state (every second)
        App-->>Page: Steps and jobs so far
    end
    Agent-->>App: Short summary
    App-->>Page: Open, closed and not sure jobs
    
```

**The idea that matters:** the AI reads and proposes, and code decides. `check_door` accepts a requirement only if its quote is really in the posting, and the verdict follows from the requirements by rule.

## MCP tools

| Tool | What it does | Kind |
|---|---|---|
| `search_jobs`, `find_company_jobs` | Find live jobs on the web and on company job boards | Internet |
| `read_job` | Read one posting in full | Internet |
| `check_door` | Check the quotes and decide open, closed or not sure | Rules |
| `count_doors` | Count the doors, and answer "what if I learn..." | Rules |
| `save_job`, `list_jobs` | Create and read saved jobs | Local file |
| `update_job`, `delete_job` | Change and delete saved jobs, after you approve | Local file |
| `show_dashboard` | A dashboard of saved jobs, made with Prefab | UI |

## Run the agent in the terminal

```powershell
python agent.py "Find computer vision jobs in India, check which ones I can get, save the ones you read to my tracker with what blocks me, and show me the dashboard."
```

It uses the profile you saved in the app. Every tool call and result is printed, and the dashboard opens in your browser.

## The main parts

| Part | Files | What it does |
|---|---|---|
| Screen | `page.py`, `theme.py`, `logo.svg` | Draws the page. It holds no rules |
| Web server | `app.py`, `views.py` | Routes, one run at a time, and what the screen shows |
| Agent | `agent.py`, `prompts.py`, `gemini.py` | The loop, its limits, and what the AI is told |
| Tools | `server.py`, `permissions.py`, `dashboard.py` | The MCP server, approval and read-only mode, the dashboard |
| Job sources | `internet.py`, `boards.py`, `places.py`, `filters.py` | Web search, company boards, countries, your filters |
| Verdicts | `doors.py`, `posting_lines.py` | Quote checks and the rules |
| Your details | `about.py`, `resume.py`, `redact.py` | Profile, resume reading, removing personal details |
| Storage | `registry.py`, `runs.py`, `tracker.py` | Jobs of one search, past searches, saved jobs |
| Terminal | `agent.py`, `client.py` | The agent without the web app, and the dashboard alone |
| Checks | `tests/`, `scripts/` | Tests without an AI, a key check, and an accuracy check |

### What is saved, and where

| File | What is in it |
|---|---|
| `data/profile.json` | Your form |
| `data/jobs.json` | The jobs you saved |
| `data/runs/<time>/input.json` | What one search was asked to do |
| `data/runs/<time>/jobs.json` | The jobs that search found, and their verdicts. Job texts are deleted after a day |
| `data/runs/<time>/steps.json` | Every tool call and result, and how the run ended |

The last 20 searches are kept. git ignores the whole `data` folder.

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

To measure how good the verdicts are (uses your free Gemini allowance, and needs the posting texts
downloaded by the extension's test):

```powershell
python scripts/accuracy.py
```

Before each commit, check that no key is about to be shared:

```powershell
python scripts/check_secrets.py
```

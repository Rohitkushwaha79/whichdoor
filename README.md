# WhichDoor

**WhichDoor is a Chrome extension with an AI agent that searches live jobs, shows which ones you appear able to get today, and quotes the exact line that blocks you from the rest.**

![WhichDoor after a real search: closed doors with the exact line that blocks each one, and the agent's steps beside them](docs/screenshot.png)

Many job tools give you a score. WhichDoor shows proof. Every open or closed verdict comes with a line from the posting, and code checks that the line is really there before you see it.

You can then ask "What if I learn SQL?" and see which doors would change.

## Set up

You need Chrome 123 or newer, [Node 25](https://nodejs.org) or newer, and a free Gemini key.

```bash
git clone https://github.com/Rohitkushwaha79/whichdoor.git
cd whichdoor
npm ci
npm run build
```

1. Open `chrome://extensions` and turn on **Developer mode** (top right).
2. Click **Load unpacked** and choose the `dist` folder.
3. Create a free key at [aistudio.google.com/apikey](https://aistudio.google.com/apikey).
4. Click the WhichDoor icon, paste the key, choose your resume or type your skills, and click **Find my doors**.

**Recommended:** also add a free [Tavily](https://app.tavily.com) key in Settings. Without it, jobs come from one website, Himalayas. With it, WhichDoor also searches company hiring pages, job sites such as Wellfound and Shine, and the wider web.

### Filters

| Filter | Choices |
|---|---|
| Date posted | Past 24 hours, past week, past month |
| Workplace | Remote, on-site or hybrid (needs a web search key, unless you name a company) |
| Job type | Full-time, part-time, contract, internship |
| Level | Entry, mid, senior |

Code applies the filters, so the AI cannot forget them. Some sites give only the date a job was last updated, and a page that does not state its job type or level can still slip through.

## How the agent works

An agent is an AI model in a loop, with tools it can ask for. The model decides the next step, and code carries it out.

### The main parts

```mermaid
flowchart TB
    subgraph ext["Chrome extension, running in your browser"]
        Panel["<b>Side panel</b><br>profile, resume,<br>doors, live steps"]
        Loop["<b>Agent loop</b><br>keeps the<br>full history"]
        Tools["<b>Six tools</b><br>check input, act,<br>explain errors"]
        Registry["<b>Job registry</b><br>job IDs, texts,<br>verdicts"]
        Panel <-- "goal in,<br>steps out" --> Loop
        Loop <-- "call in,<br>result out" --> Tools
        Tools <--> Registry
    end
    Loop <-- "history out, next step back" --> Model["<b>AI model</b><br>Gemini or GLM"]
    Tools <-- "search in, live jobs out" --> Sources["<b>Job sources</b><br>Himalayas,<br>company job boards,<br>web search (optional)"]
```

### One run, step by step

The model has no memory between calls, so every query carries the whole story so far.

```mermaid
sequenceDiagram
    actor You
    participant Agent as Agent loop
    participant AI as AI model
    participant Tools as Tools (code)
    You->>Agent: "Find my doors" and your profile
    loop Until the AI asks for no more tools
        Agent->>AI: Goal and every reply, tool call and result so far
        AI-->>Agent: Why, and which tool to use next
        Agent->>Tools: Run the tool
        Note over Tools: Search jobs, read a posting,<br/>or check the AI's quotes
        Tools-->>Agent: Result, or an error that explains the fix
        Agent-->>You: Show the step live
    end
    AI-->>Agent: Final summary
    Agent-->>You: Open, closed and unsure doors, each with its proof
```

You see each step live: the reason the AI gives, the tool, its input, the result and any error. A run stops when the agent is done, when you press **Stop**, or when it reaches a limit (14 model calls, 12 postings or 4 minutes).

A run finds more jobs than it checks. **Check more jobs** starts a new run with the ones that are left, and keeps the doors you already have.

### The six tools

| Tool | What it does |
|---|---|
| `search_jobs` | Searches live remote jobs by role or skill |
| `search_web` | Searches company hiring pages, job sites and the wider web. Leaves out lists of jobs and, with Tavily, pages older than a month. Offered only when you add a Tavily or Serper key |
| `find_company_jobs` | Finds jobs on a company's own board, or checks whether a repost is listed there |
| `read_job` | Opens the full text of one posting |
| `check_door` | Records open, closed or unsure, and **rejects any quote that is not in the posting** |
| `count_doors` | Counts the verdicts and answers "what if I learn...?" |

An AI model alone cannot do this reliably: it does not know today's jobs, it can invent links and quotes, and it can miscount. Here, code handles links, quotes and counts. The AI handles reading and judgement.

### How it was built

```mermaid
flowchart LR
    Spec["<b>1. Spec</b><br>what it<br>must do"] --> Types["<b>2. Types</b><br>how parts<br>talk"]
    Types --> Build["<b>3. Build</b><br>loop, tools,<br>panel"]
    Build --> Test["<b>4. Test</b><br>code and<br>browser"]
    Test --> Measure["<b>5. Measure</b><br>33 labelled<br>postings"]
    Measure --> Review["<b>6. Review</b><br>by a fresh<br>reviewer"]
    Review -- "fix" --> Build
```

### What it uses

| | What | Why |
|---|---|---|
| **AI models** | Gemini 3.5 Flash-Lite | Reads postings and chooses each step. Has a free tier |
| | Gemini 3.1 Flash-Lite | Takes over if the first model is busy or reaches its limit |
| | GLM 5.3 through OpenRouter (optional) | An open-source choice. Not yet tested with a real key |
| **Jobs** | Himalayas | Search across live remote jobs |
| | Greenhouse, Lever, Ashby, SmartRecruiters | Companies' own job boards, read through their public APIs |
| | Tavily or Serper (optional) | Web search. Serper is not yet tested with a real key |
| **Extension** | Chrome Manifest V3 side panel | Stays open beside the job page. Needs no server |
| | TypeScript | JavaScript with types, which catch mistakes before the code runs |
| | pdf.js | Reads PDF resumes on your computer |
| **Building and testing** | esbuild | Packs the code into files that Chrome can load |
| | Node's test runner, Puppeteer | Test the code, and the extension in a real browser |

There is no agent framework. The loop is about 130 lines in [src/agent/loop.ts](src/agent/loop.ts), so you can read all of it.

## Examples: which tools the agent used

Four real runs on 25 December 2026, with live jobs, a live AI model and an invented job seeker. Tools are listed in the order the agent first used them.

| Question | Tools the agent used | What happened | Full log |
|---|---|---|---|
| "Find data analyst jobs." (2 years, no SQL) | `search_jobs` → `read_job` → `check_door` → `count_doors` | 12 jobs checked: 11 closed, 1 unsure | [log 1](logs/01-find-my-doors.md) |
| "Which analyst jobs at Paytm can I get?" | `find_company_jobs` → `read_job` → `check_door` → `count_doors` | 4 checked on Paytm's own board, all closed, each with the line that blocks | [log 2](logs/02-one-company.md) |
| "What if I learn SQL?" (after the first run) | `count_doors` | 3 of the 11 closed doors would open | [log 3](logs/03-what-if.md) |
| "Find data analyst jobs in Pune." (1 year) | `search_jobs` → `search_web` → `read_job` → `check_door` → `count_doors` | 2 open, 6 closed. Two web pages could not be read, and the agent moved on. It stopped at its limit of 14 AI calls | [log 4](logs/04-jobs-in-my-city.md) |

Each log holds the full conversation: every model reply, tool call, result and error. The mistakes are left in, because you can see the agent read an error message and correct itself. Long postings are shortened, because the text belongs to the employer.

## Measured results

Measured on 25 December 2026 with Gemini 3.5 Flash-Lite on 33 labelled postings: 29 real and 4 invented for tricky cases.

| Measure | Result | Target | Met |
|---|---|---|---|
| Shown quotes that exist in the posting | 100% (42 of 42) | 100% | Yes |
| Closed jobs wrongly marked open | 1 of 15 | At most 1 in 20 | **No** |
| "Unsure" verdicts | 9% (3 of 33) | At most 20% | Yes |
| Verdicts matching the label, excluding "unsure" | **80% (24 of 30)** | At least 85% | **No** |

**What this means:** most mistakes are too strict. WhichDoor sometimes closes a job over a soft requirement that a person would ignore, so read the quoted line before you skip a job.

**How far to trust it:** the labels were drafted by AI and are awaiting human review. The agent was also improved using these same postings, so new ones could score lower. The AI answers a little differently each time: the last four tests gave 81%, 77%, 77% and 80%, with small fixes in between. The one job wrongly marked open asked for "four or more years" in words. That is now fixed and has its own test, but the full accuracy test has not been repeated since.

## Limits

- "Open" means you appear to meet the stated requirements. It does not mean you will get the job.
- A checked quote is truly in the posting, but the AI can still misunderstand it. Read the line yourself.
- WhichDoor does not cover every job site, and some pages it finds cannot be read.
- Each web search uses 3 credits of your Tavily allowance.
- It does not read LinkedIn, Naukri, Indeed or Internshala. You can paste those jobs in.
- Gemini's free tier has limits. When you reach one, your results so far are kept.
- The run stops if you close the side panel.

## Privacy

- There is no WhichDoor server, account or analytics.
- Your resume is read on your computer. Its text then goes once to the AI provider, without your email, phone number and links. The file is not kept.
- Your skills and goal go to the AI provider you choose. On Gemini's free tier, Google may use this content to improve its products, so leave out private details.
- Your searches go to the job sources, and to Tavily or Serper if you add a key.
- Your keys stay in this browser and go only to their own service. Chrome does not encrypt this storage, so avoid shared computers.
- The extension cannot read your tabs or browsing history. **Clear my data** in Settings deletes everything it saved.

Remote job listings come from [Himalayas](https://himalayas.app).

## For developers

You need Node 25.

```bash
npm ci
npm run build          # creates dist/, ready for "Load unpacked"
npm test               # unit and agent tests, no key needed
npm run typecheck
npm run check:secrets  # looks for keys in the code and the build
```

Run the agent from the command line. Copy `.env.example` to `.env` and add your key first.

```bash
node --env-file=.env scripts/agent.ts --role "data analyst" --skills "Python, Excel" --posted week --more --what-if "learn SQL"
```

Measure accuracy. This uses your free Gemini allowance, and continues where it stopped if you reach the limit.

```bash
node test/eval/fetch.ts                        # download the postings
node --env-file=.env test/eval/run.ts          # run the agent and print the results
```

## Licence

[MIT](LICENSE)

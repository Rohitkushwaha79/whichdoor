"""The web app's screen, drawn with Prefab. It only shows things and sends requests; app.py does the work.

How it stays up to date:
- Everything the server knows sits in one state key, "s" (the shape of GET /api/state).
- The page asks for it every second and replaces "s".
- What you type lives in other keys (role, skills, ...), so a refresh never overwrites your typing.

Text from the web (titles, quotes) is only ever shown through a template such as {{ s.question.text }}.
Prefab fills a template once and does not look inside the result, so a "{{ }}" in a job title stays plain text.
"""

from prefab_ui.actions import Fetch, Focus, SetInterval, SetState
from prefab_ui.app import PrefabApp
from prefab_ui.components import (
    Accordion, AccordionItem, Alert, AlertDescription, AlertTitle, Badge, Button, Card, Column, Div, DropZone, Embed,
    Form, Heading, Image, Input, Label, Link, Loader, Muted, Row, Select, SelectOption, Span, Tab, Tabs, Text,
    Textarea,
)
from prefab_ui.components.control_flow import Else, ForEach, If

from about import COUNTRIES, EXAMPLE
from filters import FILTER_CHOICES
from theme import THEME

# The keys of about.to_form(...). Each one is a state key bound to a box on the screen.
PERSON = ("role", "skills", "years", "country", "place", "education", "languages")
FIELDS = (*PERSON, *FILTER_CHOICES)
CHECKED = ("role", "skills", "years")  # the fields about.check_profile can complain about
EMPTY_FORM = {**dict.fromkeys(FIELDS, ""), "country": "IN", **dict.fromkeys(FILTER_CHOICES, "any")}

FILTER_LABELS = {"posted": "Date posted", "workplace": "Workplace", "type": "Job type", "level": "Level"}
STATUSES = ("applied", "interview", "offer", "rejected")
NO_ANSWER = SetState("message", "The app did not answer. Is it still running?")

# Ready-made requests under the agent box: the button's words, and what it types.
EXAMPLE_REQUESTS = (
    ("Find, save and show", "Find jobs that fit me, save the open ones and show my dashboard"),
    ("Show my dashboard", "Show my dashboard"),
)


def build_page(form: dict, state: dict) -> PrefabApp:
    """The whole screen. form fills the boxes (about.to_form), state is what GET /api/state returns."""
    with Column(gap=4, css_class="wd-app") as view:
        app_bar()
        setup_notice()
        with Div(css_class="wd-layout"):
            with Column(gap=3, css_class="wd-side"):  # your side: who you are and what you want
                profile_panel()
                paste_box()
                past_searches()
                clear_data()
            with Column(gap=3, css_class="wd-main"):  # the agent's side: what it found
                ask_box()
                approval_card()
                outcome()
                welcome()
                summary()
                with If("s.running || s.pager.all > 0 || s.steps.length > 0 || s.saved.length > 0"):
                    results_tabs()
        dock()
    return PrefabApp(title="WhichDoor", view=view, state=first_state(form, state), theme=THEME, on_mount=keep_asking())


def first_state(form: dict, state: dict) -> dict:
    """Every state key has a value from the start: Prefab shows a template as it is when its key is missing."""
    return {
        "s": state,
        **{name: form.get(name, EMPTY_FORM[name]) for name in FIELDS},
        **{f"err_{name}": "" for name in CHECKED},
        **{f"marked_{name}": False for name in PERSON},  # which boxes the resume filled
        **{f"undo_{name}": "" for name in PERSON},  # what they held before
        "resume_busy": False, "resume_token": "", "resume_message": "", "resume_note": "", "resume_files": [],
        "can_undo": False,
        "paste_text": "", "paste_error": "",
        "whatif_text": "", "ask_text": "",
        "message": "", "offline": False, "confirm_clear": False, "tab": "doors",
    }


# ---------- Talking to the server ----------


def keep_asking() -> SetInterval:
    """Once a second, fetch what the server knows and put it in "s"."""
    return SetInterval(1000, on_tick=Fetch.get(
        "/api/state",
        on_success=[SetState("s", "{{ $result }}"), SetState("offline", False)],
        on_error=SetState("offline", True),
    ))


def post(url: str, body: dict, after: tuple = ()) -> Fetch:
    """One button press: send JSON, show the new state and the server's message, then run "after"."""
    return Fetch.post(url, body=body, on_error=NO_ANSWER, on_success=[
        SetState("s", "{{ $result.state }}"),
        SetState("message", "{{ $result.message | '' }}"),
        *after,
    ])


def start_run(kind: str, text: str = "", job_id: str = "", after: tuple = ()) -> Fetch:
    """Every way of starting the agent sends the same body to the same route."""
    form = {name: f"{{{{ {name} }}}}" for name in FIELDS}
    errors = [SetState(f"err_{name}", f"{{{{ $result.errors.{name} | '' }}}}") for name in CHECKED]
    return post("/api/runs", {"kind": kind, "form": form, "text": text, "job_id": job_id}, (*errors, *after))


def tracker(action: str, job_id: str, status: str = "") -> Fetch:
    return post("/api/tracker", {"action": action, "job_id": job_id, "status": status})


def inside(item, name: str) -> str:
    """The template for one field of a loop item. Needed for "key" and "time": on the item itself, Python
    would find Prefab's own attributes of those names instead."""
    return f"{{{{ {item.key}.{name} }}}}"


# ---------- Top ----------


def door(look: str, size: str = "") -> None:
    """The drawn door: open, closed or unsure. It is decoration, and the verdict is always written next to it."""
    with Div(css_class=f"wd-door wd-{look} {size}"):
        Div(css_class="wd-light")
        Div(css_class="wd-leaf")


def app_bar() -> None:
    with Div(css_class="wd-bar"):
        Image(src="/logo.svg", alt="WhichDoor logo", css_class="wd-logo")
        with Column(gap=0):
            Span("WhichDoor", css_class="wd-brand")
            Muted("See which jobs you can get today, and what blocks you from the rest.")


def setup_notice() -> None:
    with If("s.setup.length > 0"):
        with Alert(variant="warning"):
            AlertTitle("A key is missing")
            with ForEach("s.setup") as item:
                AlertDescription(f"{inside(item, 'key')}: {item.help}", css_class="wd-text")
            AlertDescription("Put it in the .env file in the app folder, then start the app again.")


# ---------- Left column ----------


def resume_box() -> None:
    with Column(gap=2):
        with If("resume_busy"):
            with Row(gap=2, align="center"):
                Loader(size="sm")
                Text("Reading your resume...", css_class="wd-grow")
                Button("Cancel", variant="outline", size="sm", on_click=[
                    SetState("resume_busy", False),
                    SetState("resume_message", "Cancelled. Nothing was changed."),
                ])
        with Else():
            with Div(css_class="wd-drop"):
                DropZone(name="resume_files", label="Drop your resume to fill this form",
                         description="PDF, Word or text, up to 5 MB", accept=".pdf,.docx,.txt,.md",
                         max_size=5 * 1024 * 1024, on_change=send_resume())
        with If("resume_message"):
            Text("{{ resume_message }}", css_class="text-sm font-medium")
        with If("resume_note"):
            Muted("{{ resume_note }}")
        with If("can_undo"):
            Button("Undo", variant="outline", size="sm", on_click=undo_resume())
        Muted("Read on this computer. Its text goes to Gemini once, without your name line, email, phone number "
              "or links. On the free tier, Google may use it.", css_class="text-xs")


def send_resume() -> list:
    """What happens when a file is dropped: $event is [{name, size, type, data (base64)}]."""
    token = "$event.0.name + '/' + $event.0.size"  # tells this upload from a later one
    wanted = f"resume_busy && resume_token == {token}"  # false after Cancel
    return [
        SetState("resume_token", f"{{{{ {token} }}}}"),
        SetState("resume_busy", True),
        SetState("resume_message", ""),
        SetState("resume_note", ""),
        Fetch.post("/api/resume", body={"files": "{{ $event }}"}, on_success=fill_from_resume(wanted), on_error=[
            SetState("resume_busy", False), SetState("resume_message", NO_ANSWER.value), SetState("resume_files", []),
        ]),
    ]


def fill_from_resume(wanted: str) -> list:
    """Puts the server's answer in the boxes. A box the resume says nothing about keeps what you had."""
    ok = f"{wanted} && $result.ok"
    had_something = " || ".join(name for name in PERSON if name != "country")
    steps = [
        SetState("s", "{{ $result.state }}"),
        SetState("can_undo", f"{{{{ {ok} ? ({had_something} ? true : false) : can_undo }}}}"),
    ]
    for name in PERSON:
        found = f"$result.form.{name}"
        said = from_resume(name)
        steps += [
            SetState(f"undo_{name}", f"{{{{ {ok} ? {name} : undo_{name} }}}}"),
            SetState(f"marked_{name}", f"{{{{ {ok} ? ({said} ? true : false) : marked_{name} }}}}"),
            SetState(name, f"{{{{ {ok} && {said} ? {found} : {name} }}}}"),
        ]
    done = "'Filled from your resume. Check it before you search.'"
    return steps + [
        SetState("resume_note", f"{{{{ {ok} ? ($result.note | '') : resume_note }}}}"),
        SetState("resume_message", f"{{{{ {wanted} ? ($result.ok ? {done} : $result.message) : resume_message }}}}"),
        SetState("resume_busy", f"{{{{ {wanted} ? false : resume_busy }}}}"),
        SetState("resume_files", []),  # the file's contents need not stay in the page
    ]


def from_resume(name: str) -> str:
    """True when the resume itself gave this field. The form in the answer also holds your saved values, so
    app.py lists the found fields in "filled". The page's expressions have no "in", hence one test per place.
    Without that list, any value in the form counts."""
    listed = " || ".join(f"$result.filled.{place} == '{name}'" for place in range(len(PERSON)))
    return f"($result.filled ? ({listed}) : $result.form.{name})"


def undo_resume() -> list:
    """Puts back what the resume replaced, but keeps anything you have typed since (those lost their mark)."""
    steps = []
    for name in PERSON:
        steps += [SetState(name, f"{{{{ marked_{name} ? undo_{name} : {name} }}}}"), SetState(f"marked_{name}", False)]
    return steps + [
        SetState("can_undo", False),
        SetState("resume_note", ""),
        SetState("resume_message", "Your earlier answers are back."),
    ]


def profile_panel() -> None:
    """Everything a search needs, in one card, with the main button at the end."""
    with Card(css_class="wd-panel"):
        with Row(gap=2, align="center", justify="between"):
            Heading("About you", level=2, css_class="wd-heading")
            Button("Try an example", variant="link", size="sm", on_click=use_example())
        resume_box()
        profile_form()
        filter_form()
        search_buttons()


def profile_form() -> None:
    with Column(gap=3):
        text_field("role", "Job you want", placeholder="Data analyst", max_length=80)
        with Column(gap=1):
            field_label("skills", "Your skills")
            Textarea(name="skills", id="skills", rows=2, placeholder="Python, SQL, Excel", max_length=2000,
                     on_change=unmark("skills"))
            Muted("List every tool you know. A missing skill counts against you.", css_class="text-xs")
            field_error("skills")
        with Div(css_class="wd-pair"):
            text_field("years", "Years of experience", placeholder="0", input_type="number", min=0, max=50, step=0.5)
            with Column(gap=1):
                field_label("country", "Country")
                with Select(name="country", id="country", on_change=unmark("country")):
                    for code, name in COUNTRIES.items():
                        SelectOption(value=code, label=name)
        with Div(css_class="wd-pair"):
            text_field("place", "City", placeholder="Pune or remote", max_length=80, optional=True)
            text_field("education", "Education", placeholder="BSc Statistics", max_length=120, optional=True)
        text_field("languages", "Languages", placeholder="English, Hindi", max_length=120, optional=True)


def text_field(name: str, label: str, optional: bool = False, **box) -> None:
    """A label, a box bound to the state key "name", and its error message."""
    with Column(gap=1):
        field_label(name, label, optional)
        Input(name=name, id=name, on_change=unmark(name), **box)
        if name in CHECKED:
            field_error(name)


def field_label(name: str, label: str, optional: bool = False) -> None:
    with Row(gap=2, align="center", css_class="flex-wrap"):
        Label(label, for_id=name, optional=optional)
        with If(f"marked_{name}"):
            Badge("from resume", variant="info")


def field_error(name: str) -> None:
    with If(f"err_{name}"):
        Text(f"{{{{ err_{name} }}}}", css_class="text-sm text-destructive")


def unmark(name: str) -> SetState:
    """Once you edit a box, it is yours again."""
    return SetState(f"marked_{name}", False)


def use_example() -> list:
    """An example person. Your own filters stay."""
    steps = []
    for name in PERSON:
        steps += [SetState(name, EXAMPLE[name]), SetState(f"marked_{name}", False)]
    steps += [SetState(f"err_{name}", "") for name in CHECKED]
    return steps + [
        SetState("can_undo", False), SetState("resume_busy", False),
        SetState("resume_message", ""), SetState("resume_note", ""),
    ]


def filter_form() -> None:
    with Column(gap=2):
        Span("Filters", css_class="wd-label")
        with Div(css_class="wd-pair"):
            for name, choices in FILTER_CHOICES.items():
                with Column(gap=1):
                    Label(FILTER_LABELS[name], for_id=name)
                    with Select(name=name, id=name):
                        SelectOption(value="any", label="Any time" if name == "posted" else "Any")
                        for value, words in choices.items():
                            SelectOption(value=value, label=words)
        Muted("Fewer filters find more jobs.", css_class="text-xs")


def search_buttons() -> None:
    used = [SetState(f"marked_{name}", f"{{{{ $result.ok ? false : marked_{name} }}}}") for name in PERSON]
    used.append(SetState("can_undo", "{{ $result.ok ? false : can_undo }}"))
    with Div(css_class="wd-go"):
        Button("Find my doors", icon="door-open", disabled="{{ s.running || resume_busy }}",
               on_click=start_run("search", after=tuple(used)))


def paste_box() -> None:
    with Column(gap=2):
        with Accordion():
            with AccordionItem("Paste a job"):
                with Column(gap=2):
                    Label("Text of the job posting", for_id="paste_text")
                    Textarea(name="paste_text", id="paste_text", rows=4, on_change=SetState("paste_error", ""))
                    Muted("Copy the whole posting from any site, such as LinkedIn or Naukri. "
                          "It is checked in your next search.", css_class="text-xs")
                    with If("paste_error"):
                        Text("{{ paste_error }}", css_class="text-sm text-destructive")
                    Button("Add this job", variant="secondary", on_click=Fetch.post(
                        "/api/pasted", body={"text": "{{ paste_text }}"}, on_error=NO_ANSWER, on_success=[
                            SetState("s", "{{ $result.state }}"),
                            SetState("paste_error", "{{ $result.ok ? '' : $result.message }}"),
                            SetState("paste_text", "{{ $result.ok ? '' : paste_text }}"),
                        ]))
        with ForEach("s.pasted") as job:
            with Row(gap=2, align="center"):
                Text(job.title, css_class="wd-grow wd-text text-sm")
                Button("Remove", variant="ghost", size="sm",
                       on_click=post("/api/pasted/remove", {"index": f"{job.index}"}))


def past_searches() -> None:
    with If("s.runs.length > 0"):
        with Card(css_class="wd-panel"):
            Span("Past searches", css_class="wd-label")
            with Column(gap=1):
                with ForEach("s.runs") as run:
                    Button(run.label, size="sm", disabled="{{ s.running }}",
                           variant=f"{{{{ {run.id.key} == s.run_id ? 'secondary' : 'ghost' }}}}",
                           css_class="w-full justify-start whitespace-normal h-auto text-left",
                           on_click=post("/api/runs/open", {"id": f"{run.id}"}))


def clear_data() -> None:
    with If("confirm_clear"):
        with Alert(variant="destructive"):
            AlertTitle("Clear my data?")
            AlertDescription("This deletes your profile, saved jobs and all past searches from this computer. "
                             "It can't be undone. Your .env file is not touched.")
            with Row(gap=2, css_class="flex-wrap"):
                Button("Delete everything", variant="destructive", size="sm",
                       on_click=post("/api/clear", {}, after=forget_form()))
                Button("Keep my data", variant="outline", size="sm", on_click=SetState("confirm_clear", False))
    with Else():
        Button("Clear my data", variant="ghost", size="sm", on_click=SetState("confirm_clear", True))


def forget_form() -> tuple:
    """After the server deleted everything, empty the boxes too. Nothing changes if it refused."""
    empty = {**EMPTY_FORM, "paste_text": "", "whatif_text": "", "ask_text": "", "resume_message": "", "resume_note": ""}
    steps = []
    for name, value in empty.items():
        steps.append(SetState(name, f"{{{{ $result.ok ? '{value}' : {name} }}}}"))
    steps += [SetState(f"marked_{name}", False) for name in PERSON]
    steps += [SetState(f"err_{name}", "") for name in CHECKED]
    return (*steps, SetState("can_undo", False), SetState("confirm_clear", False))


# ---------- Right column ----------


def approval_card() -> None:
    """The agent is waiting for a yes or no. The question stays in view while you scroll."""
    with If("s.question"):
        with Card(css_class="wd-ask wd-panel"):
            Heading("Your approval is needed", level=2, css_class="wd-heading")
            Text("{{ s.question.text }}", css_class="wd-text")
            with Row(gap=2):
                for label, yes, look in (("Approve", True, "default"), ("Deny", False, "outline")):
                    Button(label, variant=look,
                           on_click=post("/api/approvals", {"id": "{{ s.question.id }}", "approve": yes}))


def outcome() -> None:
    """How the last search ended, when there is something to say."""
    with If("s.outcome.text"):
        with If("s.outcome.kind == 'problem'"):
            with Alert(variant="destructive"):
                AlertDescription("{{ s.outcome.text }}", css_class="wd-text")
        with Else():
            with Alert():
                AlertDescription("{{ s.outcome.text }}", css_class="wd-text")


def welcome() -> None:
    """Before the first search: what the app does, in three steps."""
    with If("!s.running && s.pager.all == 0 && !s.summary.text"):
        with Card(css_class="wd-welcome"):
            with Div(css_class="wd-hall"):
                for look in ("closed", "open", "unsure"):
                    door(look, "wd-big")
            Span("Which jobs can you get today?", css_class="wd-title-big")
            with Div(css_class="wd-steps"):
                for number, title, words in (
                    ("1", "Tell us about you", "Type it, or drop your resume."),
                    ("2", "Find my doors", "The agent reads live job postings."),
                    ("3", "See why", "Each closed job shows the line that blocks you."),
                ):
                    with Div(css_class="wd-how"):
                        with Column(gap=2):
                            Span(number, css_class="wd-number")
                            Text(title, css_class="font-semibold")
                            Muted(words)





def summary() -> None:
    """Two lines of the agent's words. Point at it to read all of it."""
    with If("s.summary.text"):
        with Div(css_class="wd-summary"):
            Span("{{ s.summary.title }}", css_class="wd-label")
            Text("{{ s.summary.text }}", css_class="wd-text text-sm")


def results_tabs() -> None:
    with Tabs(name="tab", value="doors"):
        with Tab("Doors", value="doors"):
            doors_tab()
        with Tab("Agent steps", value="steps"):
            steps_tab()
        with Tab("My jobs", value="jobs"):
            jobs_tab()


def show_doors(door: str, page: str, then: tuple = ()) -> Fetch:
    """Asks the server for one kind of door and one page of it."""
    return post("/api/view", {"door": door, "page": page}, then)


def door_filter() -> None:
    """One row above the jobs: which doors to show, and the "what if" box."""
    with Div(css_class="wd-toolbar"):
        with Div(css_class="wd-filter"):
            for key, label, count in (("all", "All", "s.pager.all"), ("open", "Open", "s.counts.open"),
                                      ("closed", "Closed", "s.counts.closed"), ("unsure", "Not sure", "s.counts.unsure")):
                Button(f"{label}  {{{{ {count} }}}}", id=f"wd-show-{key}", size="sm", css_class=f"wd-{key}",
                       variant=f"{{{{ s.pager.door == '{key}' ? 'default' : 'outline' }}}}",
                       on_click=show_doors(key, "1"))
        what_if_box()


def page_buttons() -> None:
    with If("s.pager.pages > 1"):
        with Row(gap=3, align="center", justify="between", css_class="flex-wrap"):
            Muted("Jobs {{ s.pager.text }}", css_class="text-sm")
            with Row(gap=2, align="center"):
                # Focusing the filter scrolls back to the top of the list.
                top = (Focus("wd-show-all"),)
                Button("‹ Previous", variant="outline", size="sm", disabled="{{ s.pager.page <= 1 }}",
                       on_click=show_doors("{{ s.pager.door }}", "{{ s.pager.previous }}", top))
                Text("Page {{ s.pager.page }} of {{ s.pager.pages }}", css_class="text-sm font-medium")
                Button("Next ›", variant="outline", size="sm",
                       disabled="{{ s.pager.page >= s.pager.pages }}",
                       on_click=show_doors("{{ s.pager.door }}", "{{ s.pager.next }}", top))


def doors_tab() -> None:
    with Column(gap=3):
        with If("s.pager.all > 0"):
            door_filter()
            with Row(gap=3, align="center", justify="between", css_class="flex-wrap"):
                Muted("{{ s.counts.checked }}. Open means you seem to meet what is asked, not that you will get the job.",
                      css_class="text-xs")
                with If("s.can_more && !s.running"):
                    Button("Check more jobs", variant="secondary", size="xs", on_click=start_run("more"))
        with If("s.pager.all > 0 && s.cards.length == 0"):
            Muted("No jobs behind this kind of door. Press All to see every job.")
        with If("s.pager.all == 0"):
            Muted("{{ s.running ? 'Jobs appear here as soon as the agent has checked them.' : 'No jobs checked yet.' }}")
        with Div(css_class="wd-grid"):
            with ForEach("s.cards") as card:
                door_card(card)
        page_buttons()


def door_card(card) -> None:
    """One judged job. "card" stands for the current item of s.cards."""
    with Card(css_class=f"wd-job wd-{card.verdict}"):
        with Div(css_class="wd-job-head"):
            door(f"{card.verdict}")
            with Column(gap=1, css_class="wd-grow"):
                with Row(gap=2, align="center", css_class="flex-wrap"):
                    Span(card.word, css_class="wd-pill")
                    with If(card.met_summary.key):
                        Muted(card.met_summary, css_class="text-xs")
                Heading(card.title, level=3, css_class="wd-job-title wd-text")
                with If(card.place.key):
                    Muted(card.place)
        with If(f"{card.blockers.key}.length > 0"):
            with Div(css_class="wd-blocks"):
                with Column(gap=2):
                    Span("What blocks you", css_class="wd-label")
                    with ForEach(card.blockers) as blocker:
                        requirement(blocker)
        with If(card.why.key):
            Text(card.why, css_class="text-sm wd-text wd-why")
        with If(card.quote.key):
            with Column(gap=1):
                Span("From the posting", css_class="wd-label")
                Text(card.quote, css_class="wd-quote")
        with If(f"{card.met.key}.length > 0"):
            with Accordion():
                with AccordionItem("See what you meet"):
                    with Column(gap=3):
                        with ForEach(card.met) as met:
                            requirement(met)
        card_foot(card)


def requirement(item) -> None:
    """A must-have and the line of the posting that states it."""
    with Column(gap=1):
        Text(f"{item.label}: {item.needs}", css_class="text-sm font-medium wd-text")
        Text(item.quote, css_class="wd-quote text-sm")


def card_foot(card) -> None:
    with Div(css_class="wd-actions"):
        with If(card.link.key):
            Link("Open job", href=card.link, target="_blank", css_class="wd-open-link")
        with If(f"{card.know_label.key} && !s.running"):
            Button(card.know_label, variant="secondary", size="sm", on_click=know_this(card))
        Button("Save", icon="bookmark", variant="outline", size="sm", disabled="{{ s.running }}",
               on_click=tracker("save", f"{card.job_id}"))
    with Row(gap=2, align="center", css_class="flex-wrap"):
        # Himalayas asks for a link back wherever its jobs are shown.
        with If(f"{card.source.key} == 'via Himalayas'"):
            Link("via Himalayas", href="https://himalayas.app/", css_class="text-xs underline")
        with Else():
            Muted(card.source, css_class="text-xs")
        with If(card.facts.key):
            Muted(card.facts, css_class="text-xs")


def know_this(card) -> Fetch:
    """"I know this": the server recounts with the skills, and the page adds them to your skills box.

    Without that, your next search would send the old list. An almost open door has 1 to 3 blockers,
    all of them skills, so three steps cover them. The server removes a skill that is listed twice.
    """
    add = []
    for number in range(3):
        skill = f"{card.blockers.key}.{number}.needs"
        add.append(SetState("skills", f"{{{{ $result.ok && {skill} ? skills + ', ' + {skill} : skills }}}}"))
    return start_run("know", job_id=f"{card.job_id}", after=tuple(add))


def steps_tab() -> None:
    with Column(gap=3):
        with If("s.run_id"):
            Link("Save the log of this search", href="/api/runs/{{ s.run_id }}/log.md",
                 css_class="underline text-sm")
        with If("s.steps.length == 0"):
            Muted("No steps yet. Each thing the agent does will be listed here.")
        with ForEach("s.steps") as step:
            step_card(step)
        with If("s.running"):
            with Row(gap=2, align="center"):
                Loader(size="sm")
                Muted("{{ s.status }}")


def step_card(step) -> None:
    with Card(css_class="wd-panel"):
        with Div(css_class="wd-step"):
            Span(f"{step.n}", css_class="wd-number")
            with Column(gap=2, css_class="wd-grow"):
                with Row(gap=2, align="center", css_class="flex-wrap"):
                    Span(step.tool, css_class="wd-code")
                    with If(step.tag.key):
                        Badge(step.tag, variant=f"{{{{ {step.tag.key} == 'Back on track' ? 'success' : 'destructive' }}}}")
                with If(step.why.key):
                    Text(step.why, css_class="font-medium wd-text")
                Text(step.result, css_class="text-sm wd-text")
                with If(step.hint.key):
                    Text(f"What to try next: {step.hint}", css_class="text-sm font-medium wd-text")
                with If(step.details.key):
                    with Accordion():
                        with AccordionItem("Full input and result"):
                            with Column(gap=1):
                                with If(step.input.key):
                                    Muted(step.input, css_class="wd-text")
                                Muted(inside(step, "time"), css_class="text-xs")
                                Text(step.details, css_class="wd-json")


def jobs_tab() -> None:
    """The tracker. Update and delete go through the server's tools, which ask for approval first."""
    with Column(gap=3):
        with If("s.saved.length == 0"):
            Muted("No saved jobs yet. Press Save on a job, or ask the agent to save the good ones.")
        with ForEach("s.saved") as job:
            saved_job(job)
        Heading("Dashboard", level=2, css_class="wd-heading mt-2")
        Embed(url="/screen?v={{ s.screen_version }}", width="100%", height="560px")


def saved_job(job) -> None:
    with Card(css_class="wd-panel"):
        with Row(gap=2, align="center", css_class="flex-wrap"):
            Text(f"{job.title} at {job.company}", css_class="font-semibold wd-grow wd-text")
            Badge(job.status, variant="secondary")
            Badge(job.door, variant="outline")
        with If(job.blocker.key):
            Muted(f"Blocked by: {job.blocker}", css_class="wd-text")
        with Div(css_class="wd-actions"):
            Muted("Mark as")
            for status in STATUSES:
                Button(status.title(), variant="outline", size="xs",
                       disabled=f"{{{{ s.running || {job.status.key} == '{status}' }}}}",
                       on_click=tracker("update", f"{job.id}", status))
            Button("Delete", variant="destructive", size="xs", disabled="{{ s.running }}",
                   on_click=tracker("delete", f"{job.id}"))
            with If(job.link.key):
                Link("Open job", href=job.link, target="_blank", css_class="underline text-sm")


def what_if_box() -> None:
    with If("s.can_whatif && !s.running"):
        with Div(css_class="wd-inline wd-whatif"):
            ask_form("whatif_text", "What if I...", "What if I learn SQL?", "Ask", "whatif")


def ask_box() -> None:
    """One box for anything: the agent picks the tools itself."""
    with Div(css_class="wd-inline wd-command"):
        ask_form("ask_text", "Ask the agent", "Ask the agent: find data analyst jobs in Pune and show my dashboard",
                 "Send", "request")
        with If("!s.running && !ask_text && s.pager.all == 0"):
            with Div(css_class="wd-actions"):
                Muted("Try:", css_class="text-xs")
                for label, request in EXAMPLE_REQUESTS:
                    Button(label, variant="outline", size="xs", on_click=SetState("ask_text", request))


def ask_form(name: str, label: str, placeholder: str, button: str, kind: str) -> None:
    """One box and one button. It is a form, so Enter sends it. The box empties once the server accepts."""
    send = start_run(kind, text=f"{{{{ {name} }}}}",
                     after=(SetState(name, f"{{{{ $result.ok ? '' : {name} }}}}"),))
    with Form(gap=1, on_submit=send):
        Label(label, for_id=name)
        with Row(gap=2, align="center"):
            Input(name=name, id=name, placeholder=placeholder, max_length=500 if kind == "request" else 200,
                  required=True, css_class="wd-grow")
            Button(button, button_type="submit", disabled="{{ s.running }}")


# ---------- Bottom ----------


def dock() -> None:
    """Stays in the bottom corner: what the agent is doing, and messages from the server."""
    with Div(css_class="wd-dock"):
        with If("offline"):
            with Card(css_class="wd-toast"):
                Text("The app is not answering. Is it still running?", css_class="text-destructive")
        with If("message"):
            with Card(css_class="wd-toast"):
                with Row(gap=3, align="center"):
                    Text("{{ message }}", css_class="wd-grow wd-text text-sm")
                    Button("Close", variant="ghost", size="sm", on_click=SetState("message", ""))
        with If("s.running"):
            with Card(css_class="wd-toast"):
                with Row(gap=3, align="center"):
                    Loader(size="sm")
                    with Column(gap=0, css_class="wd-grow"):
                        Text("{{ s.status }}", css_class="text-sm font-medium wd-text")
                        Muted("{{ s.clock }}", css_class="text-xs")
                        with If("s.question"):
                            Muted("Waiting for you: Approve or Deny.", css_class="text-xs")
                    Button("Stop", variant="destructive", size="sm", on_click=post("/api/runs/stop", {}))

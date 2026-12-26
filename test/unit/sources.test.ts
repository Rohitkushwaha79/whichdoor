import assert from "node:assert/strict";
import { test } from "node:test";
import { findBoard, slugsFor } from "../../src/jobs/boards.ts";
import { decodeEntities, htmlToText } from "../../src/jobs/html.ts";
import { createHttp } from "../../src/jobs/http.ts";
import { isLocationInCountry } from "../../src/jobs/location.ts";
import { createSources } from "../../src/jobs/sources.ts";
import { companyFromTitle, markdownToText } from "../../src/jobs/web.ts";
import type { SourceJob } from "../../src/types.ts";

const never = new AbortController().signal;
const json = (body: unknown, status = 200, headers?: HeadersInit) => new Response(JSON.stringify(body), { status, headers });
const notFound = () => json({ error: "not found" }, 404);

interface Call { url: string; init: RequestInit }

/** A fetch that answers from a list of address parts. Anything not listed is a 404. */
function fakeFetch(routes: Record<string, (url: string, init?: RequestInit) => Response | Promise<Response>>) {
  const calls: Call[] = [];
  const fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const match = Object.keys(routes).find((part) => url.includes(part));
    return match ? routes[match]!(url, init) : notFound();
  }) as unknown as typeof globalThis.fetch;
  return { fetch, calls };
}

const emptySmartRecruiters = { "smartrecruiters.com": () => json({ totalFound: 0, content: [] }) };
const greenhouseJob = (id: number, title = "Data Analyst") => ({
  id, title, absolute_url: `https://job-boards.eu.greenhouse.io/acme/jobs/${id}`, location: { name: "Pune, India" },
  first_published: "2026-12-01T00:00:00-05:00", updated_at: "2026-12-20T00:00:00-05:00", company_name: "Acme",
});
const webJob: SourceJob = { title: "x", company: "", location: "", url: "https://acme.com/job", source: "web" };

// ---------- HTML ----------
test("html: blocks and list items become lines", () => {
  assert.equal(
    htmlToText("<h3>Needs</h3><ul>\n<li><p>3+ years of <b>SQL</b></p></li>\n<li>Excel<br>and R&amp;D</li></ul><p>Pay:\n good</p>"),
    "Needs\n\n- 3+ years of SQL\n- Excel\nand R&D\n\nPay: good",
  );
});

test("html: hidden content never comes out", () => {
  assert.equal(htmlToText("a<script>if (1 < 2) alert('<p>x</p>')</script>b<style>p{}</style><!-- <p>no</p> -->c<SCRIPT>open"), "abc");
});

test("html: comparison signs and odd attributes survive", () => {
  assert.equal(htmlToText("<p title=\"a > b\">Need < 5 years &lt;or&gt; more</p>"), "Need < 5 years <or> more");
});

test("html: entities", () => {
  assert.equal(decodeEntities("Rock &amp; roll&nbsp;&rsquo;&#8211;&#x20B9;&#146;&eacute;&unknown;&#0;"), "Rock & roll ’–₹’é&unknown;");
  assert.equal(decodeEntities("&amp;lt;"), "&lt;", "decodes one level only");
});

test("html: hostile input stays fast", () => {
  for (const part of ["<a", "<a=\"", "<script>", "<!--", "&amp", "<li>", " \n"]) {
    const start = performance.now();
    htmlToText(part.repeat(100_000));
    assert.ok(performance.now() - start < 1500, `slow on ${JSON.stringify(part)}`);
  }
});

// ---------- Location ----------
test("location: India", () => {
  const yes = ["Bengaluru-VTP, India", "Noida, Uttar Pradesh", "Bangalore", "Remote", "Remote, worldwide", "Anywhere in the world", "", "IN-Remote",
    "London; Pune", "Remote - APAC", "Hyderabad, Telangana", "Remote (Hybrid)", "Mumbai", "PUNE", "IN"];
  const no = ["Remote - Germany", "US-Remote", "San Francisco, CA", "Gary, IN", "Indianapolis, Indiana", "Hyderabad, Sindh, Pakistan",
    "Jobs in Berlin", "Remote - Southeast Asia", "San Francisco, Seattle, Remote", "US"];
  for (const place of yes) assert.equal(isLocationInCountry(place, "IN"), true, place);
  for (const place of no) assert.equal(isLocationInCountry(place, "IN"), false, place);
});

test("location: other countries work by name and code", () => {
  assert.equal(isLocationInCountry("Berlin, Germany", "DE"), true);
  assert.equal(isLocationInCountry("DE - Berlin", "de"), true);
  assert.equal(isLocationInCountry("US-NYC", "US"), true);
  assert.equal(isLocationInCountry("London, UK", "GB"), true);
  assert.equal(isLocationInCountry("San Francisco, CA", "CA"), false);
  assert.equal(isLocationInCountry("Pune, India", "DE"), false);
});

// ---------- Himalayas ----------
test("himalayas: maps a job and keeps the link unchanged", async () => {
  const link = "https://himalayas.app/companies/acme/jobs/x?utm_source=api";
  const { fetch, calls } = fakeFetch({ himalayas: () => json({ totalCount: 53, jobs: [
    { title: "Analyst", excerpt: "Short", companyName: "Acme", minSalary: 50000, maxSalary: 70000, salaryPeriod: "annual", currency: "USD",
      locationRestrictions: [], description: "<p>SQL</p>", pubDate: 1796322658, applicationLink: link },
    { title: "B", companyName: "Acme", minSalary: 5, maxSalary: null, currency: null, applicationLink: link,
      locationRestrictions: ["Chile", "Peru", "India", "Spain", "Italy", "France"] },
  ] }) });
  const { total, jobs } = await createSources({ fetch }).searchRemote({ query: "data analyst", country: "in", level: "any" }, never);
  assert.equal(total, 53);
  assert.equal(jobs[0]!.url, link);
  assert.equal(jobs[0]!.pay, "USD 50,000 to 70,000 per year");
  assert.equal(jobs[0]!.date?.kind, "updated");
  assert.equal(jobs[0]!.text, "SQL");
  assert.equal(jobs[0]!.location, "Remote, worldwide");
  assert.equal(jobs[1]!.pay, undefined, "no currency, no pay");
  assert.equal(jobs[1]!.location, "Remote: India and 5 other countries");
  assert.ok(!calls[0]!.url.includes("seniority"));
  assert.ok(calls[0]!.url.includes("country=IN"));
});

// ---------- Boards ----------
test("boards: address guesses", () => {
  const slugs = (name: string) => slugsFor(name).map(({ slug }) => slug);
  assert.deepEqual(slugs("Pine Labs"), ["pinelabs", "pine-labs"]);
  assert.deepEqual(slugs("Swiggy Pvt. Ltd."), ["swiggy"]);
  assert.deepEqual(slugs("paytm.com"), ["paytm"]);
  assert.deepEqual(slugsFor("Sarvam AI").map(({ exact }) => exact), [true, true, false]);
  assert.deepEqual(slugs("!!"), []);
});

test("boards: the one with the most jobs wins", async () => {
  const { fetch } = fakeFetch({
    "greenhouse.io/v1/boards/acme/jobs": () => json({ jobs: [greenhouseJob(1)] }),
    "ashbyhq.com": () => json({ jobs: [1, 2].map((id) => ({ id: `${id}`, title: "T", jobUrl: `https://jobs.ashbyhq.com/acme/${id}`, descriptionHtml: "<p>x</p>" })) }),
    ...emptySmartRecruiters,
  });
  assert.equal((await createSources({ fetch }).findBoard("Acme", never))?.source, "ashby");
});

test("boards: a failing system does not hide a board found elsewhere", async () => {
  const { fetch } = fakeFetch({
    "greenhouse.io/v1/boards/acme/jobs": () => json({ jobs: [greenhouseJob(1)] }),
    "lever.co": () => { throw new TypeError("network"); },
    ...emptySmartRecruiters,
  });
  const board = await createSources({ fetch }).findBoard("Acme", never);
  assert.equal(board?.url, "https://job-boards.eu.greenhouse.io/acme");
  assert.equal(board?.jobs[0]?.date?.kind, "posted");
});

test("boards: a system that never answers does not cost us a board that was found", async () => {
  const { fetch: answer } = fakeFetch({ "greenhouse.io/v1/boards/acme/jobs": () => json({ jobs: [greenhouseJob(1)] }), ...emptySmartRecruiters });
  const fetch = ((url: string, init: RequestInit) => url.includes("lever.co")
    ? new Promise((_, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason)))
    : answer(url, init)) as unknown as typeof globalThis.fetch;
  const keepAlive = setTimeout(() => {}, 2_000);
  const started = performance.now();
  const board = await findBoard(createHttp({ fetch, timeoutMs: 1_500 }), "Acme", never, 100);
  clearTimeout(keepAlive);
  assert.equal(board?.source, "greenhouse");
  assert.ok(performance.now() - started < 1_000, "it stops waiting for the slow system");
});

test("boards: null when nobody has one, an error when some could not be asked", async () => {
  assert.equal(await createSources({ fetch: fakeFetch(emptySmartRecruiters).fetch }).findBoard("Acme", never), null);
  const { fetch } = fakeFetch({ "lever.co": () => json({}, 500), ...emptySmartRecruiters });
  await assert.rejects(createSources({ fetch }).findBoard("Acme", never), { code: "source_down" });
});

test("greenhouse: escaped HTML is read as text", async () => {
  const { fetch } = fakeFetch({ "/jobs/1": () => json({ content: "&lt;p&gt;3+ years&amp;nbsp;of R&amp;amp;D&lt;/p&gt;" }) });
  const text = await createSources({ fetch }).readText({ ...webJob, source: "greenhouse", ref: "acme/1" }, never);
  assert.equal(text, "3+ years of R&D");
});

test("lever: the text includes the requirement lists, the location includes the country", async () => {
  const { fetch } = fakeFetch({
    "lever.co": () => json([{ id: "a", text: "Analyst", hostedUrl: "https://jobs.lever.co/acme/a", country: "US", createdAt: 1796910160012,
      categories: { location: "Remote", allLocations: ["Remote"] }, descriptionPlain: "About us", additionalPlain: "Bye",
      lists: [{ text: "You need", content: "<li>SQL</li><li>Excel</li>" }] }]),
    ...emptySmartRecruiters,
  });
  const sources = createSources({ fetch });
  const job = (await sources.findBoard("Acme", never))!.jobs[0]!;
  assert.equal(job.text, "About us\n\nYou need\n- SQL\n- Excel\n\nBye");
  assert.equal(job.location, "Remote, United States");
  assert.equal(sources.isInCountry(job, "IN"), false);
});

test("smartrecruiters: reads every page and joins the sections", async () => {
  const posting = (id: number) => ({ id: `${id}`, name: "T", company: { identifier: "ACME", name: "Acme" }, location: { fullLocation: "Pune, MH, India" } });
  const { fetch } = fakeFetch({
    "offset=100": () => json({ totalFound: 101, content: [posting(101)] }),
    "postings?limit": () => json({ totalFound: 101, content: Array.from({ length: 100 }, (_, i) => posting(i)) }),
    "postings/7": () => json({ jobAd: { sections: { qualifications: { title: "Qualifications", text: "<p>SQL</p>" }, jobDescription: { title: "Job", text: "<p>Work</p>" } } } }),
  });
  const sources = createSources({ fetch });
  const board = await sources.findBoard("Acme", never);
  assert.equal(board?.jobs.length, 101);
  assert.equal(board?.jobs[7]?.url, "https://jobs.smartrecruiters.com/ACME/7");
  assert.equal(await sources.readText(board!.jobs[7]!, never), "Job\nWork\n\nQualifications\nSQL");
});

// ---------- Web ----------
const tavilyResults = () => json({ results: [
  { url: "https://acme.com/job", title: "Data Analyst at Acme", content: "Pune" },
  { url: "https://in.linkedin.com/jobs/1", title: "x", content: "" },
  { url: "https://glassdoor.co.in/1", title: "x", content: "" },
  { url: "https://x.com/1", title: "x", content: "" },
  { url: "http://insecure.com/1", title: "x", content: "" },
  { url: "https://netflix.com/1", title: "Analyst", content: "" },
] });
const serperResults = () => json({ organic: [{ title: "Analyst", link: "https://b.com/1", snippet: "s" }] });

test("web: filters sites and sends the key only as a header", async () => {
  const { fetch, calls } = fakeFetch({ "tavily.com/search": tavilyResults });
  const { provider, jobs } = await createSources({ tavilyKey: "test-key", fetch }).searchWeb("analyst", never);
  assert.equal(provider, "tavily");
  assert.deepEqual(jobs.map(({ url, company }) => [url, company]), [["https://acme.com/job", "Acme"], ["https://netflix.com/1", ""]]);
  assert.equal(new Headers(calls[0]!.init.headers).get("authorization"), "Bearer test-key");
  assert.ok(!`${calls[0]!.url}${calls[0]!.init.body}`.includes("test-key"));
});

test("web: recent pages from three kinds of website, taken in turn, without lists, repeats or unreadable sites", async () => {
  const page = (url: string, title: string) => ({ url, title, content: "" });
  const { fetch, calls } = fakeFetch({ "tavily.com/search": (_url: string, init?: RequestInit) => {
    const { include_domains: sites } = JSON.parse(String(init?.body));
    if (sites?.includes("lever.co")) return json({ results: [1, 2, 3, 4].map((n) => page(`https://jobs.lever.co/acme-pay/${n}`, `Analyst ${n}`)).concat(page("https://jobs.lever.co/acme-pay/1/apply", "Analyst 1"), page("https://jobs.lever.co/acme-pay", "Acme Pay")) });
    if (sites) return json({ results: [page("https://wellfound.com/jobs/1", "Data Analyst at Kite | Wellfound")] });
    return json({ results: [page("https://site.in/x", "1251 Data Analyst Jobs in India | Site"), page("https://site.in/data-analyst-jobs-in-pune", "Data Analyst"), page("https://www.foundit.in/job/1", "Data Analyst"), page("https://kitron.com/jobs/7", "Trainee")] });
  } });
  const { jobs } = await createSources({ tavilyKey: "t", fetch }).searchWeb("analyst", never);
  assert.deepEqual(jobs.map(({ url }) => url), ["https://jobs.lever.co/acme-pay/1", "https://wellfound.com/jobs/1", "https://jobs.lever.co/acme-pay/2", "https://jobs.lever.co/acme-pay/3", "https://kitron.com/jobs/7"]);
  assert.deepEqual([jobs[0]!.company, jobs[1]!.company, jobs[1]!.title], ["Acme pay", "Kite", "Data Analyst at Kite"]);
  assert.ok(calls.every(({ init }) => JSON.parse(String(init.body)).time_range === "month"));
});

test("web: one failed search does not lose the others", async () => {
  let n = 0;
  const { fetch } = fakeFetch({ "tavily.com/search": () => (n++ ? tavilyResults() : json({}, 400)) });
  assert.ok((await createSources({ tavilyKey: "t", fetch }).searchWeb("analyst", never)).jobs.length > 0);
});

test("web: Serper takes over when Tavily has no key, no allowance or fails", async () => {
  for (const status of [401, 429, 432, 433, 500]) {
    const { fetch } = fakeFetch({ "tavily.com": () => json({}, status), "serper.dev": serperResults });
    assert.equal((await createSources({ tavilyKey: "t", serperKey: "s", fetch }).searchWeb("q", never)).provider, "serper", `${status}`);
  }
  const { fetch, calls } = fakeFetch({ "serper.dev": serperResults });
  await createSources({ serperKey: "s", fetch }).searchWeb("q", never);
  assert.equal(calls.length, 1);
});

test("web: error codes", async () => {
  const cases = [[401, "bad_key"], [403, "bad_key"], [429, "rate_limited"], [432, "quota_reached"], [500, "source_down"]] as const;
  for (const [status, code] of cases) {
    const { fetch } = fakeFetch({ "tavily.com": () => json({}, status) });
    await assert.rejects(createSources({ tavilyKey: "t", fetch }).searchWeb("q", never), { code });
  }
});

test("web: reading a page needs Tavily", async () => {
  await assert.rejects(createSources({ serperKey: "s", fetch: fakeFetch({}).fetch }).readText(webJob, never), { code: "cannot_read_page" });
  const { fetch } = fakeFetch({ extract: () => json({ results: [], failed_results: [{ url: "x" }] }) });
  await assert.rejects(createSources({ tavilyKey: "t", fetch }).readText(webJob, never), { code: "cannot_read_page" });
  const ok = fakeFetch({ extract: () => json({ results: [{ raw_content: "## Needs\n* **3+ years** of [SQL](https://x.y)" }] }) });
  assert.equal(await createSources({ tavilyKey: "t", fetch: ok.fetch }).readText(webJob, never), "Needs\n- 3+ years of SQL");
});

test("web: search is offered only with a key", () => {
  assert.equal(createSources({ tavilyKey: "  " }).canSearchWeb, false);
  assert.equal(createSources({ serperKey: "s" }).canSearchWeb, true);
});

test("web: company guesses are cautious", () => {
  const cases: [string, string][] = [
    ["Data Analyst at Pine Labs | Lever", "Pine Labs"], ["Acme is hiring Data Analysts", "Acme"], ["Infosys Hiring Freshers 2026", "Infosys"],
    ["Job Application for Data Analyst at Groww", "Groww"], ["Data Analyst at Acme in Pune", "Acme"],
    ["We are hiring Analysts", ""], ["Data Analyst Jobs in Pune", ""], ["100 Jobs at Top Companies", ""], ["Work at Home Analyst", ""],
  ];
  for (const [title, company] of cases) assert.equal(companyFromTitle(title), company, title);
  assert.equal(companyFromTitle("Data Analyst (Fresher) Job in Nexgen at Pune - Shine.com", "data analyst fresher Pune"), "", "a place is not a company");
  assert.equal(companyFromTitle("🚨 Accenture is hiring – Fresher"), "Accenture");
});

test("web: markdown marks are removed but text stays", () => {
  assert.equal(markdownToText("![logo](a.png)\n# Title\n**SQL** and snake_case\n\\- C\\+\\+"), "Title\nSQL and snake_case\n- C++");
});

// ---------- Requests ----------
test("http: at most 4 at once per host, and other hosts are not held up", async () => {
  let active = 0;
  let most = 0;
  let others = 0;
  const http = createHttp({ fetch: (async (url: string) => {
    if (url.includes("other")) others++;
    else most = Math.max(most, ++active);
    await new Promise((resolve) => setTimeout(resolve, 10));
    if (!url.includes("other")) active--;
    return json({});
  }) as unknown as typeof fetch });
  const work = Array.from({ length: 12 }, (_, i) => http.getJson(`https://a.com/${i}`, never));
  const other = http.getJson("https://other.com/", never);
  await other;
  assert.equal(others, 1);
  await Promise.all(work);
  assert.equal(most, 4);
});

test("http: identical GETs are fetched once, failures are not remembered", async () => {
  let failing = true;
  const { fetch, calls } = fakeFetch({ "a.com": () => (failing ? json({}, 500) : json({ n: 1 })) });
  const http = createHttp({ fetch });
  await assert.rejects(http.getJson("https://a.com/", never));
  failing = false;
  assert.deepEqual(await http.getJson("https://a.com/", never), { n: 1 });
  await http.getJson("https://a.com/", never);
  assert.equal(calls.length, 2);
});

test("http: after a 429 the host is left alone", async () => {
  const { fetch, calls } = fakeFetch({ "a.com": () => json({}, 429, { "retry-after": "60" }) });
  const http = createHttp({ fetch });
  await assert.rejects(http.getJson("https://a.com/1", never), { code: "rate_limited" });
  await assert.rejects(http.getJson("https://a.com/2", never), { code: "rate_limited" });
  assert.equal(calls.length, 1);
});

/** Never answers, but reacts to its signal like the real fetch. */
const hanging = ((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
  init.signal!.addEventListener("abort", () => reject(init.signal!.reason));
})) as unknown as typeof fetch;

test("http: a slow service is source_down, a user stop is an abort", async () => {
  // Node may exit while only an AbortSignal.timeout is pending, so a normal timer keeps it alive.
  const alive = setTimeout(() => {}, 5000);
  try {
    await assert.rejects(createHttp({ fetch: hanging, timeoutMs: 20 }).getJson("https://a.com/", never), { code: "source_down" });

    const stop = new AbortController();
    const sources = createSources({ fetch: hanging, tavilyKey: "t", serperKey: "s" });
    // Six searches: four are running and two are waiting in the queue.
    const work = Array.from({ length: 6 }, () => sources.searchWeb("q", stop.signal));
    const board = sources.findBoard("Acme", stop.signal);
    setTimeout(() => stop.abort(), 10);
    for (const result of await Promise.allSettled([...work, board])) {
      assert.equal(result.status === "rejected" && result.reason.name, "AbortError");
    }
  } finally {
    clearTimeout(alive);
  }
});

test("http: a reply that is not JSON is source_down", async () => {
  const { fetch } = fakeFetch({ "a.com": () => new Response("<html>") });
  await assert.rejects(createHttp({ fetch }).getJson("https://a.com/", never), { code: "source_down" });
});

test("a slow first answer is tried once more, a second timeout is reported", async () => {
  const keepAlive = setTimeout(() => {}, 5000);
  try {
    let calls = 0;
    const slowOnce = ((_url: string, init: RequestInit) => ++calls === 1
      ? new Promise((_, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason)))
      : Promise.resolve(json({ ok: 1 }))) as unknown as typeof globalThis.fetch;
    assert.deepEqual(await createHttp({ fetch: slowOnce, timeoutMs: 20 }).getJson("https://a.com/", never), { ok: 1 });
    assert.equal(calls, 2);
  } finally {
    clearTimeout(keepAlive);
  }
});

test("a board found through a shortened name is marked as a guess and keeps its own name", async () => {
  const lever = [{ id: "9", text: "Analyst", hostedUrl: "https://jobs.lever.co/scale/9", categories: { location: "Pune" } }];
  const { fetch } = fakeFetch({ "api.lever.co/v0/postings/scale?": () => json(lever) });
  const board = await createSources({ fetch }).findBoard("Scale AI", never);
  assert.equal(board?.guessed, true);
  assert.equal(board?.company, "scale");
  assert.equal(board?.jobs[0]?.company, "scale");
});

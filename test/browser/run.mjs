// Checks every panel state in a real Brave window. The AI and the job sources are replaced by fake-start.ts.
// Usage: npm run test:browser [-- path to a Chromium browser]
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import puppeteer from "puppeteer-core";
import { buildExtension } from "../../build.mjs";

// The checks run in two halves at the same time, each in its own browser with its own data.
const half = Number(process.argv.find((arg) => arg.startsWith("--half="))?.slice(7) ?? 0);
if (!half) {
  const run = (n) => new Promise((done) => spawn(process.execPath, [...process.argv.slice(1), `--half=${n}`], { stdio: "inherit" }).on("close", done));
  const codes = await Promise.all([run(1), run(2)]);
  process.exit(codes.every((code) => code === 0) ? 0 : 1);
}

const executablePath = process.argv.slice(2).find((arg) => !arg.startsWith("--")) ?? "C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe";
const shots = resolve("test/browser/shots");
const work = mkdtempSync(join(tmpdir(), "whichdoor-"));
const extension = join(work, "extension");
mkdirSync(shots, { recursive: true });

const standIns = {
  name: "stand-ins",
  setup(build) {
    build.onResolve({ filter: /\/agent\/start\.ts$/ }, () => ({ path: resolve("test/browser/fake-start.ts") }));
    build.onResolve({ filter: /\/log\.ts$/ }, () => ({ path: resolve("test/browser/fake-log.ts") }));
    build.onResolve({ filter: /\/resume\/(read-file|to-profile)\.ts$/ }, () => ({ path: resolve("test/browser/fake-resume.ts") }));
  },
};
await buildExtension(extension, [standIns]);

const browser = await puppeteer.launch({
  executablePath, headless: false, userDataDir: join(work, "profile"), enableExtensions: [extension],
  // Without the last four, Windows slows the page down whenever another window covers it.
  args: ["--no-first-run", "--no-default-browser-check", "--disable-renderer-backgrounding", "--disable-background-timer-throttling", "--disable-backgrounding-occluded-windows", "--disable-features=CalculateNativeWinOcclusion", "--window-size=700,950"],
});
const giveUp = setTimeout(() => { console.error("The browser test took too long"); void browser.close().finally(() => process.exit(1)); }, 90_000);

const problems = [];
let checks = 0;
const passed = (what) => { checks++; console.log(`ok  ${what}`); };

try {
  const target = await browser.waitForTarget((t) => t.type() === "service_worker" && t.url().endsWith("/background.js"), { timeout: 15_000 });
  const worker = await target.worker();
  const address = `chrome-extension://${new URL(target.url()).host}/panel.html`;
  const page = await browser.newPage();
  page.setDefaultTimeout(8_000);
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => { if (["error", "warn"].includes(message.type())) problems.push(message.text()); });

  // ---------- Helpers ----------
  const theme = (value) => page.emulateMediaFeatures([{ name: "prefers-color-scheme", value }]);
  const text = (selector) => page.$eval(selector, (node) => node.innerText);
  const visible = (selector) => page.$eval(selector, (node) => node.checkVisibility());
  const until = (check, ...args) => page.waitForFunction(check, { polling: 30 }, ...args);
  const ended = () => until(() => document.querySelector("#running").checkVisibility() === false);
  const set = (selector, value) => page.$eval(selector, (node, v) => { node.value = v; }, value);
  // Clicks through the page's own hit testing, so a covered button fails the test.
  const click = async (selector) => { await page.waitForSelector(selector, { visible: true }); await page.click(selector); };
  const search = async (role) => {
    if (await visible("#brief")) await click("#brief-edit");
    await set("#role", role);
    await click("#profile .primary");
  };

  /** Runs in the page: sideways overflow, and text with too little contrast. */
  const inspect = () => {
    const found = [];
    for (const area of document.querySelectorAll("html, main, #side, #doors, #steps")) {
      if (area.checkVisibility() && area.scrollWidth > area.clientWidth) found.push(`${area.id || area.tagName} scrolls sideways: ${area.scrollWidth} > ${area.clientWidth}`);
    }
    const canvas = new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true });
    const paint = (layers) => {
      canvas.clearRect(0, 0, 1, 1);
      for (const colour of layers) { canvas.fillStyle = colour; canvas.fillRect(0, 0, 1, 1); }
      return [...canvas.getImageData(0, 0, 1, 1).data].slice(0, 3);
    };
    const luminance = (rgb) => rgb.map((c) => c / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)).reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode.parentElement;
      if (!walker.currentNode.data.trim() || !node.checkVisibility() || node.closest(".hidden-text, option, :disabled")) continue;
      const layers = [];
      for (let up = node; up; up = up.parentElement) {
        // The strongest point of the glow behind an open door.
        if (up.matches(".card.open, .card.would-open")) layers.unshift(getComputedStyle(up).getPropertyValue("--glow"));
        layers.unshift(getComputedStyle(up).backgroundColor);
      }
      const back = luminance(paint(layers));
      const front = luminance(paint([...layers, getComputedStyle(node).color]));
      const ratio = (Math.max(back, front) + 0.05) / (Math.min(back, front) + 0.05);
      if (ratio < 4.5) found.push(`contrast ${ratio.toFixed(2)}: "${walker.currentNode.data.trim().slice(0, 40)}"`);
    }
    return found;
  };

  /** Checks the state at 320 px and 380 px in both themes, and saves pictures of it. */
  const capture = async (name, { full = false } = {}) => {
    for (const colours of ["light", "dark"]) {
      await theme(colours);
      await page.setViewport({ width: 320, height: 800 });
      assert.deepEqual(await page.evaluate(inspect), [], `${name}, ${colours}, 320 px`);
      await page.setViewport({ width: 380, height: 800 });
      assert.deepEqual(await page.evaluate(inspect), [], `${name}, ${colours}, 380 px`);
      if (full) await page.setViewport({ width: 380, height: await page.evaluate(() => document.querySelector("main").scrollHeight + 130) });
      await page.screenshot({ path: join(shots, `${name}-${colours}.png`) });
      await page.setViewport({ width: 380, height: 800 });
    }
    passed(`${name}: no sideways scrolling at 320 px, and readable contrast in both themes`);
  };

  await page.setViewport({ width: 380, height: 800 });
  await page.goto(address);
  await page.waitForSelector("#setup", { visible: true });

  if (half === 1) {
    // ---------- First use ----------
    assert.equal(await page.title(), "WhichDoor");
    assert.equal((await worker.evaluate(() => chrome.sidePanel.getPanelBehavior())).openPanelOnActionClick, true);
    assert.equal(await page.$eval("#setup-help a", (a) => a.href), "https://aistudio.google.com/apikey");
    assert.equal(await page.$eval("#setup-key", (input) => input.type), "password");
    await capture("01-first-use");
    await click("#setup-form .primary");
    assert.match(await text("#setup-error"), /Paste your key/);
    await page.type("#setup-key", "test-key");
    await page.keyboard.press("Enter");
    await page.waitForSelector("#profile", { visible: true });
    passed("first use asks for a key, explains a missing one and saves it");

    // ---------- Empty ----------
    await click("#profile .primary");
    assert.equal(await page.evaluate(() => document.activeElement.id), "role");
    assert.match(await text("#years-error"), /0 is fine/);
    await capture("02-empty-with-errors");

    // ---------- Resume ----------
    const field = (id) => page.$eval(`#${id}`, (node) => node.value);
    const resumeState = (state) => until((wanted) => document.querySelector("#resume").dataset.state === wanted, state);
    const upload = async (name, content) => {
      writeFileSync(join(work, name), content);
      await (await page.$("#resume-file")).uploadFile(join(work, name));
    };
    assert.equal(await page.$eval("#resume-file", (input) => input.labels[0].innerText), "Fill from my resume");
    await upload("Private Person.pdf", "good secret-resume-text");
    await until(() => /Finding your skills/.test(document.querySelector("#resume-message").textContent));
    assert.equal(await page.evaluate(() => document.activeElement.id), "resume-cancel");
    await resumeState("done");
    assert.match(await text("#resume"), /Filled from your resume\. Check it before you search\.\s+Counted 2 years/);
    assert.deepEqual(await Promise.all(["role", "years", "country"].map(field)), ["Computer vision engineer", "2", "IN"]);
    assert.match(await field("skills"), /^Python, PyTorch.*Git$/);
    assert.equal(await visible("#resume-undo"), false, "nothing was replaced, so there is nothing to undo");
    assert.equal(await page.evaluate(() => document.querySelectorAll(".from-resume").length), 7);
    assert.equal(await page.evaluate(() => window.starts), undefined, "a resume never starts a search");
    assert.deepEqual(Object.keys(await page.evaluate(() => chrome.storage.local.get(null))), ["v1:settings"]);
    await page.type("#years", "5");
    assert.equal(await page.$eval("#years", (node) => node.matches(".from-resume, [aria-describedby*=from-resume]")), false);
    await until(() => /Filled from your resume/.test(document.querySelector("#announcer").textContent));
    await capture("16-resume-done");

    await upload("partial.txt", "partial");
    await until(() => document.querySelector("#skills").value === "Figma");
    assert.equal(await field("role"), "Computer vision engineer", "an empty value never replaces an answer");
    await click("#resume-undo");
    assert.match(await field("skills"), /^Python, PyTorch/);
    assert.equal(await page.evaluate(() => document.querySelectorAll(".from-resume").length), 0);

    await upload("slow.docx", "slow");
    await until(() => /backup model/.test(document.querySelector("#resume-message").textContent));
    await capture("15-resume-reading");
    await click("#resume-cancel");
    await page.evaluate(() => window.answerLate());
    await new Promise((done) => setTimeout(done, 400));
    assert.equal(await page.$eval("#resume", (node) => node.dataset.state), "idle");
    assert.equal(await page.evaluate(() => document.querySelectorAll(".from-resume").length), 0, "a late answer is ignored");

    await upload("locked.pdf", "locked");
    await resumeState("error");
    assert.match(await text("#resume"), /locked with a password[^]*Try again/);
    await capture("17-resume-error");
    const drop = (selector, names) => page.evaluate((target, list) => {
      const dataTransfer = new DataTransfer();
      for (const name of list) dataTransfer.items.add(new File(["good"], name));
      return document.querySelector(target).dispatchEvent(new DragEvent("drop", { dataTransfer, bubbles: true, cancelable: true }));
    }, selector, names);
    await drop("#resume", ["photo.png"]);
    await until(() => /can read PDF, Word/.test(document.querySelector("#resume-message").textContent));
    assert.equal(await drop("#role", ["cv.pdf"]), false, "a file dropped beside the box does not replace the panel");
    await drop("#resume", ["cv.pdf"]);
    await resumeState("done");
    await drop("#resume", ["cv.pdf", "letter.pdf"]);
    await until(() => /one file at a time/.test(document.querySelector("#resume-message").textContent));
    await upload("rejected.txt", "rejected");
    await until(() => document.querySelector("#settings").checkVisibility() && /didn't accept this key/.test(document.querySelector("#settings-message").innerText));
    await click("#settings-close");
    assert.doesNotMatch(JSON.stringify(await page.evaluate(() => chrome.storage.local.get(null))), /secret-resume|Private Person/);
    passed("a resume fills the form, can be cancelled and undone, explains problems, and is not stored");

    await click("#example");
    assert.equal(await page.$eval("#resume", (node) => node.dataset.state), "idle");
    assert.equal(await page.$eval("#years", (input) => input.value), "0");
    await click("#paste-toggle");
    await page.type("#paste-text", "short");
    await click("#paste-add");
    assert.match(await text("#paste-error"), /too short/);
    for (const n of [1, 2]) {
      await set("#paste-text", `Pasted posting number ${n}\n${"We are looking for someone who enjoys numbers. ".repeat(4)}`);
      await click("#paste-add");
    }
    await click("#pasted li:first-child button");
    assert.equal(await page.$$eval("#pasted li", (items) => items.length), 1);
    await capture("03-profile-and-paste");
    passed("the example fills the form, and pasted jobs can be added and removed");

    // ---------- Running ----------
    await page.evaluate(() => { window.fakeDelay = 130; });
    await page.$eval("#profile", (form) => { form.requestSubmit(); form.requestSubmit(); });
    assert.equal(await page.evaluate(() => window.starts), 1, "a double submit starts one run");
    await until(() => document.querySelector("#thinking").checkVisibility() && /AI call/.test(document.querySelector("#thinking").innerText));
    assert.match(await text("#thinking-text"), /Thinking… AI call \d+, Gemini 3.5 Flash-Lite|^$/);
    assert.equal(await page.evaluate(() => document.activeElement.id), "stop");
    await until(() => document.querySelectorAll(".step.recovered").length === 1);
    assert.equal(await visible("#stop"), true);
    const start = await page.evaluate(() => window.lastStart);
    assert.equal(start.profile.years, 0);
    assert.equal(start.pasted.length, 1);
    assert.equal(start.profile.languages, "English, Hindi");
    await theme("light");
    await page.screenshot({ path: join(shots, "04-running-light.png") });
    await theme("dark");
    await page.screenshot({ path: join(shots, "04-running-dark.png") });

    const gap = () => page.$eval("main", (main) => main.scrollHeight - main.scrollTop - main.clientHeight);
    await until(() => document.querySelectorAll(".step").length >= 7);
    assert.ok(await gap() < 60, "the newest step is in view");
    await page.$eval("main", (main) => { main.scrollTop = 50; });
    const before = await page.$$eval(".step", (list) => list.length);
    await until((n) => document.querySelectorAll(".step").length > n + 1, before);
    assert.ok(await gap() > 60, "a user who scrolled up is not pulled down");
    assert.match(await text(".step-notice"), /backup model/);
    await ended();
    passed("a run shows thinking, steps, a notice and a recovery, and follows the newest step until the user scrolls up");

    // ---------- Finished ----------
    assert.equal(await visible("#doors"), true);
    assert.deepEqual(await page.$$eval(".counts dd", (nodes) => nodes.map((node) => node.textContent)), ["2", "4", "1"]);
    assert.equal(await text("#checked"), "7 jobs checked");
    assert.match(await text("#answer"), /^In short\s+Two doors are open today\. Blue Mart/);
    assert.equal(await page.$$eval("#pasted li", (items) => items.length), 0);
    assert.equal(await page.$$eval("#hallway .door", (doors) => doors.length), 7);
    assert.deepEqual(await page.$$eval(".door-group h2", (nodes) => nodes.map((node) => node.textContent)), ["Open to you", "Almost open", "Closed for now", "Not sure"]);
    assert.deepEqual(await page.$$eval("#group-almost .verdict", (nodes) => nodes.map((node) => node.textContent)), ["Closed, 1 skill away: SQL", "Closed, 2 skills away: SQL, Tableau"]);
    await until(() => /Search ended/.test(document.querySelector("#announcer").textContent));
    const card = (id) => text(`[data-job=${id}]`);
    assert.match(await card("J1"), /Open\s+Associate, Reporting\s+Blue Mart, Pune[^]*Official board · Posted 9 days ago · ₹4.5/);
    assert.match(await card("J2"), /Experience: 3 years\s+“At least three years[^]*Skill: SQL[^]*Confirmed on company's board · Updated 3 days ago[^]*via Himalayas/);
    assert.match(await card("J1"), /Meets 2 of 2 must-haves/);
    assert.match(await card("J2"), /SQL queries every day”\s+Meets 1 of 3 must-haves/);
    await click("[data-job=J1] .met summary");
    assert.match(await card("J1"), /Language: English\s+“Fluent written English/);
    assert.deepEqual(await page.$eval("[data-job=J2] .open-job", (a) => [a.href, a.target, a.rel]),
      ["https://himalayas.app/companies/acme-pay/jobs/data-analyst", "_blank", "noopener noreferrer"]);
    assert.equal(await page.$("[data-job=J4] a"), null, "an address that is not https is not a link");
    assert.equal(await page.$("[data-job=J5] a"), null, "a pasted job has no link");
    assert.match(await card("J4"), /<script>window\.hacked=1<\/script>Northwind/);
    assert.match(await text("[data-job=J4] .quote"), /<script>/);
    assert.equal(await page.evaluate(() => window.hacked), undefined);
    assert.equal(await page.$("main img, main script"), null);
    await capture("05-finished");
    await capture("06-finished-full", { full: true });
    passed("doors show verdicts, proof, trust, dates, pay and safe links, and markup stays plain text");

    // ---------- Steps after the run, tabs by keyboard, logs ----------
    await page.focus("#tab-doors");
    await page.keyboard.press("ArrowRight");
    assert.equal(await page.evaluate(() => document.activeElement.id), "tab-steps");
    assert.equal(await visible("#steps"), true);
    assert.match(await text(".step.failed"), /Didn't work[^]*No jobs matched[^]*What to try next: Use a shorter/);
    assert.match(await text(".step.recovered"), /Back on track/);
    assert.match(await text(".step"), /Why this step/);
    await page.$eval(".step.failed summary", (summary) => summary.click());
    await page.waitForSelector(".step.failed pre");
    assert.equal(JSON.parse(await page.$eval(".step.failed pre:last-of-type", (pre) => pre.textContent)).error.code, "no_results");
    await capture("07-steps-full", { full: true });
    await page.$eval("main", (main) => { main.scrollTop = 420; });
    await capture("08-steps");
    await page.evaluate(() => { navigator.clipboard.writeText = async (value) => { window.copied = value; }; });
    await page.$eval("main", (main) => { main.scrollTop = 0; });
    await click("#log-copy");
    await until(() => document.querySelector("#log-status").textContent === "Copied");
    assert.match(await page.evaluate(() => window.copied), /16 steps/);
    await page.evaluate(() => { HTMLAnchorElement.prototype.click = function () { window.savedAs = this.download; }; });
    await click("#log-save");
    assert.match(await page.evaluate(() => window.savedAs), /^whichdoor-log-\d{4}-\d\d-\d\d-\d{4}\.md$/);
    passed("steps keep errors and full JSON, tabs work with arrow keys, and the log can be copied and saved");

    // ---------- What if ----------
    const original = await page.evaluate(async () => (await chrome.storage.local.get("v1:runs"))["v1:runs"][0].id);
    await page.type("#whatif-text", "learn SQL");
    await page.keyboard.press("Enter");
    await until(() => document.querySelector(".card.would-open"));
    await ended();
    assert.deepEqual(await page.evaluate(() => [window.lastStart.question, window.lastStart.previous]), ["What if I learn SQL?", original]);
    assert.match(await text("#answer"), /1 more door would open/);
    assert.match(await card("J3"), /Closed today, would open with SQL/);
    assert.equal(await page.$$eval(".card.would-open", (cards) => cards.length), 1);
    await new Promise((done) => setTimeout(done, 1000)); // let the door finish opening
    await capture("09-what-if");
    passed("a what if question recounts the doors and highlights the ones that would open");

    // ---------- Reopening ----------
    await page.reload();
    await page.waitForSelector(".card.would-open");
    assert.equal(await text("#brief-role"), "Data analyst");
    assert.equal(await page.$eval("#past-runs", (select) => select.options.length), 2);
    passed("the profile and the last run return when the panel is reopened");

    // ---------- I know this ----------
    await click("[data-job=J7] .know");
    await until(() => document.querySelector("#running").checkVisibility());
    assert.equal(await page.$$eval(".know", (buttons) => buttons.some((button) => button.checkVisibility())), false, "not offered during a run");
    await ended();
    assert.deepEqual(await page.evaluate(() => [window.lastStart.question, window.lastStart.profile.skills]), ["What if I learn SQL and Tableau?", ["Python", "Excel", "SQL", "Tableau"]]);
    assert.match(await text("#outcome"), /SQL and Tableau are now in your profile\. Search again/);
    assert.deepEqual(await page.evaluate(async () => (await chrome.storage.local.get("v1:profile"))["v1:profile"].skills), ["Python", "Excel", "SQL", "Tableau"]);
    assert.equal(await page.$eval("#skills", (node) => node.value), "Python, Excel, SQL, Tableau");
    passed("almost open doors come in order, stay counted as closed, and I know this adds the skills and recounts");

    // ---------- Full tab ----------
    await page.evaluate(() => { window.fakeDelay = 60; });
    await search("Data analyst");
    await click("#open-tab");
    assert.match(await text("#top-note"), /can't move to a tab/);
    await ended();
    assert.equal(await text("#top-note"), "");
    await click("#open-tab");
    const tab = await (await browser.waitForTarget((t) => t.url().endsWith("panel.html?view=tab"))).page();
    tab.on("pageerror", (error) => problems.push(`tab: ${error.message}`));
    tab.on("console", (message) => { if (["error", "warn"].includes(message.type())) problems.push(`tab: ${message.text()}`); });
    tab.setDefaultTimeout(8_000);
    const untilTab = (check, ...args) => tab.waitForFunction(check, { polling: 30 }, ...args);
    await tab.setViewport({ width: 1280, height: 800 });
    await tab.waitForSelector(".card.open", { visible: true });
    const seen = (selector) => tab.$eval(selector, (node) => node.checkVisibility());
    assert.deepEqual([await seen("#doors"), await seen("#steps"), await seen("#tabs"), await seen("#open-tab")], [true, true, false, false]);
    assert.deepEqual(await tab.$$eval("#doors, #steps", (nodes) => nodes.map((node) => node.role)), ["region", "region"]);
    const captureTab = async (name, width = 1280) => {
      for (const value of ["light", "dark"]) {
        await tab.emulateMediaFeatures([{ name: "prefers-color-scheme", value }]);
        await tab.setViewport({ width, height: 800 });
        assert.deepEqual(await tab.evaluate(inspect), [], `${name}, ${value}, ${width} px`);
        await tab.screenshot({ path: join(shots, `${name}-${value}.png`) });
      }
    };
    await tab.bringToFront();
    await captureTab("18-tab-finished");
    await captureTab("19-tab-960", 960);
    await tab.setViewport({ width: 380, height: 800 });
    await untilTab(() => document.querySelector("#tabs").checkVisibility() && document.querySelector("#steps").role === "tabpanel" && !document.querySelector("#steps").checkVisibility());
    await tab.setViewport({ width: 1280, height: 800 });

    // A run in the tab: the newest step stays in view, and the panel shows the run when it ends.
    const newest = () => page.$eval("#past-runs", (select) => select.options[0].value);
    const oldRun = await newest();
    await tab.evaluate(() => { window.fakeDelay = 110; document.querySelector("#brief-edit").click(); });
    await tab.click("#profile .primary");
    await untilTab(() => document.querySelectorAll(".step").length >= 9);
    assert.ok(await tab.$eval("#steps", (area) => area.scrollHeight - area.scrollTop - area.clientHeight) < 60, "the newest step is in view in the tab");
    await tab.screenshot({ path: join(shots, "20-tab-running-dark.png") });
    await tab.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "light" }]);
    await tab.screenshot({ path: join(shots, "20-tab-running-light.png") });
    assert.equal(await newest(), oldRun);
    await untilTab(() => !document.querySelector("#running").checkVisibility()).catch(async (error) => { throw new Error(`${error.message}: ${await tab.evaluate(() => document.querySelector("#dock").innerText + document.querySelectorAll(".step").length + document.visibilityState)}`); });
    await until((old) => document.querySelector("#past-runs").options[0].value !== old, oldRun);
    assert.equal(await page.$eval("#past-runs", (select) => select.selectedIndex), 0, "the panel shows the run made in the tab");

    // A form being edited in the panel is left alone when the tab saves.
    await page.bringToFront();
    await click("#brief-edit");
    await page.type("#role", " lead");
    await tab.evaluate(() => { window.fakeDelay = 5; document.querySelector("#brief-edit").click(); document.querySelector("#role").value = "Changed in the tab"; document.querySelector("#profile").requestSubmit(); });
    const second = await newest();
    await until((old) => document.querySelector("#past-runs").options[0].value !== old, second);
    assert.equal(await page.$eval("#role", (node) => node.value), "Data analyst lead");
    assert.equal(await visible("#profile"), true);
    await tab.close();
    passed("the full tab shows doors and steps together, and the two pages share runs without disturbing each other");
  } else {
    await page.type("#setup-key", "test-key");
    await page.keyboard.press("Enter");
    await click("#example");

    // ---------- Stop ----------
    await page.evaluate(() => { window.fakeDelay = 150; });
    await search("Data analyst");
    await until(() => document.querySelectorAll(".card").length === 1);
    await until(() => document.querySelector(".step.running"));
    await click("#stop");
    await ended();
    assert.match(await text("#outcome"), /You stopped this search\. 1 checked job is below\./);
    assert.equal(await page.$(".step.running"), null);
    assert.equal(await page.evaluate(() => document.activeElement.id), "outcome");
    await capture("10-stopped");
    passed("Stop keeps finished doors and says what happened");

    // ---------- Failure, no results, wrong key ----------
    await page.evaluate(() => { window.fakeDelay = 10; });
    await search("Night watch analyst");
    await until(() => /free limit/.test(document.querySelector("#outcome").innerText));
    assert.equal(await page.$$eval(".card", (cards) => cards.length), 1);
    await capture("11-failed");
    await search("Busy analyst");
    await until(() => /reached its time limit/.test(document.querySelector("#outcome").innerText));
    assert.match(await text("#answer"), /One door is closed so far/);

    assert.match(await text("#checked"), /1 job checked, 3 found/);
    assert.equal(await visible("#more"), true);
    assert.match(await text("#one-site"), /only one website, Himalayas/);
    await click("#one-site-fix");
    assert.equal(await page.evaluate(() => document.activeElement.id), "tavilyKey");
    await click("#settings-close");
    await page.$eval("main", (main) => { main.scrollTop = 0; });
    await capture("13-more");
    const before = await page.evaluate(async () => (await chrome.storage.local.get("v1:runs"))["v1:runs"][0].id);
    await click("#more");
    await until(() => document.querySelector("#running").checkVisibility());
    assert.equal(await visible("#more"), false, "not offered during a run");
    await ended();
    assert.deepEqual(await page.evaluate(() => [window.lastStart.more, window.lastStart.previous]), [true, before]);
    assert.match(await text("#checked"), /3 jobs checked/);
    assert.equal(await page.$$eval(".card", (cards) => cards.length), 3, "the earlier door stays");
    assert.equal(await visible("#more"), false, "every found job is checked");
    assert.match(await page.$eval("#past-runs", (select) => select.selectedOptions[0].text), /^More jobs, /);
    passed("Check more jobs goes on with the found jobs and keeps the earlier doors");

    // ---------- Filters ----------
    await click("#brief-edit");
    await page.select("#filter-posted", "day");
    await page.select("#filter-type", "internship");
    await page.$eval(".filters", (node) => node.scrollIntoView({ block: "center" }));
    await capture("14-filters");
    await set("#role", "Busy analyst");
    await click("#profile .primary");
    await until(() => /reached its time limit/.test(document.querySelector("#outcome").innerText));
    assert.deepEqual(await page.evaluate(() => window.lastStart.profile.filters), { posted: "day", type: "internship" });
    assert.match(await text("#brief"), /Past 24 hours · Internship/);
    await page.reload();
    await page.waitForSelector("#brief-edit", { visible: true });
    await page.evaluate(() => { window.fakeDelay = 10; });
    await click("#brief-edit");
    assert.deepEqual(await page.$$eval(".filters select", (all) => all.map((node) => node.value)), ["day", "", "internship", ""], "filters are remembered");
    await page.select("#filter-workplace", "office");
    await click("#profile .primary");
    assert.match(await text("#settings-message"), /On-site jobs come from the web search/);
    await click("#settings-close");
    if (await visible("#brief")) await click("#brief-edit");
    for (const name of ["posted", "workplace", "type"]) await page.select(`#filter-${name}`, "");
    passed("filters reach the search, are shown and remembered, and office jobs ask for a web search key");

    await search("Quantum poet");
    await until(() => /broader role/.test(document.querySelector("#outcome").innerText));
    assert.equal(await visible("#whatif"), false);
    await capture("12-no-results");
    await click("#outcome-action");
    assert.equal(await page.evaluate(() => document.activeElement.id), "role");

    await click("#settings-open");
    await set("#geminiKey", "wrong-key");
    await click("#settings-form .primary");
    await until(() => document.querySelector("#settings-status").textContent === "Saved");
    await click("#settings-close");
    await search("Data analyst");
    await until(() => document.querySelector("#settings").checkVisibility() && /didn't accept this key/.test(document.querySelector("#settings-message").innerText));
    passed("a failed run, an empty result and a wrong key each say what to do next");

    // ---------- Settings ----------
    assert.equal(await page.$eval("#geminiKey", (input) => input.type), "password");
    await click("[data-reveal=geminiKey]");
    assert.equal(await page.$eval("#geminiKey", (input) => input.type), "text");
    await click("[data-reveal=geminiKey]");
    assert.match(await text(".privacy"), /On Gemini's free tier, Google may use this content to improve its products, so don't include private details\./);
    await capture("13-settings-full", { full: true });
    await click("#clear");
    assert.equal(await page.evaluate(() => document.activeElement.id), "clear-no");
    await capture("14-clear-confirm");
    await click("#clear-yes");
    await page.waitForSelector("#setup", { visible: true });
    assert.deepEqual(await page.evaluate(() => chrome.storage.local.get(null)), {});
    assert.equal(await page.$(".card"), null);
    passed("settings hide keys, and Clear my data asks first and then removes everything");

    // ---------- Clearing during a run ----------
    await page.type("#setup-key", "test-key");
    await page.keyboard.press("Enter");
    await click("#example");
    await page.evaluate(() => { window.fakeDelay = 100; });
    await click("#profile .primary");
    await until(() => document.querySelectorAll(".step").length >= 2);
    await click("#settings-open");
    await click("#clear");
    await click("#clear-yes");
    await new Promise((done) => setTimeout(done, 400));
    assert.deepEqual(await page.evaluate(() => chrome.storage.local.get(null)), {});
    assert.equal(await visible("#dock"), false);
    passed("clearing during a run stops it and saves nothing afterwards");

    // ---------- Reduced motion ----------
    await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
    assert.equal(await page.evaluate(() => document.getAnimations().length), 0);
    passed("nothing moves when the user prefers reduced motion");
  }

  assert.deepEqual(problems, []);
  passed("no page errors or console warnings");
  console.log(`Half ${half}: ${checks} checks passed. Pictures are in ${shots}`);
} catch (error) {
  console.error(problems);
  throw error;
} finally {
  clearTimeout(giveUp);
  await browser.close();
  rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}

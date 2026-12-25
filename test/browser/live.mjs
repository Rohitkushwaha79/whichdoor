// The real extension in a real browser, with live jobs and live AI. Costs about 10 free Gemini requests.
// Usage: npm run build && node --env-file=.env test/browser/live.mjs [folder for screenshots]
// Keys never touch the disk: the extension stores a dummy key, and the real one is swapped in as each request leaves.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import puppeteer from "puppeteer-core";

const shots = resolve(process.argv[2] ?? "test/browser/shots/live");
mkdirSync(shots, { recursive: true });
const { GEMINI_API_KEY, TAVILY_API_KEY, BROWSER } = process.env;
assert.ok(GEMINI_API_KEY, "GEMINI_API_KEY is missing");

const browser = await puppeteer.launch({
  executablePath: BROWSER ?? "C:/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe",
  headless: false, userDataDir: mkdtempSync(join(tmpdir(), "whichdoor-live-")), enableExtensions: [resolve("dist")],
  args: ["--no-first-run", "--no-default-browser-check", "--disable-renderer-backgrounding", "--disable-background-timer-throttling", "--disable-backgrounding-occluded-windows", "--disable-features=CalculateNativeWinOcclusion", "--window-size=460,960"],
});
try {
  const worker = await browser.waitForTarget((t) => t.type() === "service_worker" && t.url().endsWith("/background.js"), { timeout: 15000 });
  const panel = await browser.newPage();
  const problems = [];
  const hosts = new Map();
  panel.on("pageerror", (e) => problems.push(e.message));
  panel.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) problems.push(m.text()); });
  await panel.setViewport({ width: 400, height: 880, deviceScaleFactor: 2 });
  await panel.setRequestInterception(true);
  panel.on("request", (req) => {
    const { host } = new URL(req.url());
    const headers = { ...req.headers() };
    if (req.url().startsWith("https:")) hosts.set(host, (hosts.get(host) ?? 0) + 1);
    if (host === "generativelanguage.googleapis.com") headers["x-goog-api-key"] = GEMINI_API_KEY;
    if (host === "api.tavily.com" && TAVILY_API_KEY) headers.authorization = `Bearer ${TAVILY_API_KEY}`;
    void req.continue({ headers });
  });
  await panel.goto(`chrome-extension://${new URL(worker.url()).host}/panel.html`);
  await panel.evaluate((tavily) => chrome.storage.local.set({ "v1:settings": {
    model: "gemini-3.5-flash-lite", geminiKey: "dummy-key-for-the-live-test", tavilyKey: tavily ? "dummy" : "", openrouterKey: "", serperKey: "",
  } }), Boolean(TAVILY_API_KEY));
  await panel.reload();

  await panel.type("#role", "Computer vision engineer");
  await panel.type("#skills", "Computer vision, Python, PyTorch, OpenCV, SQL, Docker, AWS");
  await panel.type("#years", "2");
  await panel.type("#education", "BSc Mathematics");
  await panel.type("#languages", "English, Hindi");
  await panel.screenshot({ path: join(shots, "1-form.png") });
  await panel.evaluate(() => document.querySelector("#profile").requestSubmit());

  const started = Date.now();
  const text = (selector) => panel.$eval(selector, (node) => node.textContent.trim());
  await panel.waitForFunction(() => Number(document.querySelector("#count-open").textContent) + Number(document.querySelector("#count-closed").textContent) >= 2, { timeout: 90000 });
  await panel.screenshot({ path: join(shots, "2-running.png") });
  await panel.waitForFunction(() => document.querySelector("#running").hidden, { timeout: 120000 });
  console.log(`Search ended after ${((Date.now() - started) / 1000).toFixed(1)} s: ${await text("#count-open")} open, ${await text("#count-closed")} closed, ${await text("#count-unsure")} unsure. ${await text("#checked")}`);
  await new Promise((r) => setTimeout(r, 900));
  await panel.screenshot({ path: join(shots, "3-doors.png") });
  await panel.click("#tab-steps");
  await panel.screenshot({ path: join(shots, "4-steps.png") });

  await panel.type("#dock input", "learn Kubernetes and TensorFlow");
  await panel.keyboard.press("Enter");
  await panel.waitForFunction(() => !document.querySelector("#running").hidden, { timeout: 5000 });
  await panel.waitForFunction(() => document.querySelector("#running").hidden, { timeout: 60000 });
  await new Promise((r) => setTimeout(r, 900));
  console.log(`What if: ${await text("#answer-title")} | ${await text("#answer-text")}`);
  await panel.screenshot({ path: join(shots, "5-what-if.png") });

  const saved = await panel.evaluate(async () => JSON.stringify(await chrome.storage.local.get(null)));
  const runs = JSON.parse(saved)["v1:runs"];
  for (const run of [runs].flat()) console.log(`Saved run: ${run.kind}, ${run.endedBy}, ${run.modelCalls} AI calls, ${run.steps.length} steps, ${run.steps.filter((s) => !s.result.ok).length} errors${run.problem ? `, ${run.problem}` : ""}`);
  assert.ok(!saved.includes(GEMINI_API_KEY) && !(TAVILY_API_KEY && saved.includes(TAVILY_API_KEY)), "a real key was stored");
  console.log("Requests:", Object.fromEntries(hosts));
  assert.deepEqual(problems, []);
  console.log("No page errors.");
} finally {
  await browser.close();
}

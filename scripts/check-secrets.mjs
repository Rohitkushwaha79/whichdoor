// Looks for API keys in every file git would include, and in dist/.
// Prints only the file, line and kind of key. It never prints the match itself.
// Run: node scripts/check-secrets.mjs [--env PATH]   Exit code 1 means something was found.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { parseArgs, parseEnv } from "node:util";

const { values } = parseArgs({ options: { env: { type: "string", multiple: true, default: [] } } });
const root = process.cwd();

const PATTERNS = [
  ["Google key", /AIza[\w-]{35}|\bAQ\.[\w-]{20,}/],
  ["Tavily key", /\btvly-[\w-]{12,}/],
  ["OpenRouter key", /\bsk-or-[\w-]{16,}/],
  ["Secret key (sk-)", /\bsk-(?!or-)[\w-]{20,}/],
  ["GitHub token", /\bgh[pousr]_[A-Za-z0-9]{20,}|\bgithub_pat_\w{20,}/],
  ["Private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  // Serper keys are plain hex, so hex only counts close to a telling word.
  ["Long hex value near a word like key or token", /(?:key|token|secret|password|serper)[^\n]{0,30}?\b[0-9a-f]{32,}\b/i],
];

/** Made-up keys in tests, such as "tvly-dev-abcdefgh". A real key is random, so it does not contain these. */
const LOOKS_FAKE = /abcdef|01234567|12345678|fake|example/i;

const KEY_NAMES = ["GEMINI_API_KEY", "OPENROUTER_API_KEY", "TAVILY_API_KEY", "SERPER_API_KEY"];
const isEnvFile = (name) => /^\.env(\..+)?$/.test(name) && name !== ".env.example";

/** Real values that must not appear anywhere: from local .env files and from the environment. */
function realValues() {
  const files = [...readdirSync(root).filter(isEnvFile).map((name) => join(root, name)), ...values.env];
  const found = files.flatMap((file) => Object.values(parseEnv(readFileSync(file, "utf8"))));
  // Short values such as "true" or "3000" would match ordinary text.
  return [...new Set([...found, ...KEY_NAMES.map((name) => process.env[name])])].filter((value) => value && value.length >= 12);
}

function filesToScan() {
  const dist = existsSync(join(root, "dist")) ? walk(join(root, "dist"), () => false) : [];
  let included;
  try {
    // -z separates names with a zero byte, so unusual file names stay intact.
    const output = execFileSync("git", ["ls-files", "-co", "--exclude-standard", "-z"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024 });
    included = output.split("\0").filter(Boolean).map((name) => join(root, name));
  } catch {
    // Not a repository yet, or git is not installed.
    included = walk(root, readIgnoreRules());
  }
  return [...new Set([...included, ...dist])].filter((file) => existsSync(file) && statSync(file).isFile());
}

function walk(folder, ignored) {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    const isFolder = entry.isDirectory();
    if (entry.name === ".git" || ignored(relative(root, path).replaceAll("\\", "/"), isFolder)) return [];
    return isFolder ? walk(path, ignored) : [path];
  });
}

/** Enough of the .gitignore rules for this project: names, folders, *, ** and !exceptions in the top file. */
function readIgnoreRules() {
  const file = join(root, ".gitignore");
  const lines = existsSync(file) ? readFileSync(file, "utf8").split(/\r?\n/) : [];
  const rules = lines.map((line) => line.trim()).filter((line) => line && !line.startsWith("#")).map((line) => {
    const keep = line.startsWith("!");
    let pattern = keep ? line.slice(1) : line;
    const foldersOnly = pattern.endsWith("/");
    if (foldersOnly) pattern = pattern.slice(0, -1);
    const anchored = pattern.includes("/");
    const body = pattern.replace(/^\//, "").replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*\*\/|\*\*|\*|\?/g, (glob) => ({ "**/": "(.*/)?", "**": ".*", "*": "[^/]*", "?": "[^/]" })[glob]);
    return { keep, foldersOnly, regex: new RegExp(`${anchored ? "^" : "(^|/)"}${body}$`) };
  });
  return (path, isFolder) => rules.reduce((ignored, rule) => ((!rule.foldersOnly || isFolder) && rule.regex.test(path) ? !rule.keep : ignored), false);
}

const secrets = realValues();
const files = filesToScan();
const findings = [];
for (const file of files) {
  const name = relative(root, file).replaceAll("\\", "/");
  if (isEnvFile(name.split("/").at(-1))) {
    findings.push(`${name}: this file holds keys and must not be included`);
    continue;
  }
  const content = readFileSync(file);
  if (content.includes(0)) continue; // images and other binary files
  content.toString("utf8").split("\n").forEach((line, index) => {
    for (const [kind, pattern] of PATTERNS) {
      const matches = line.match(new RegExp(pattern, `${pattern.flags}g`)) ?? [];
      if (matches.some((match) => !LOOKS_FAKE.test(match))) findings.push(`${name}:${index + 1}: ${kind}`);
    }
    if (secrets.some((secret) => line.includes(secret))) findings.push(`${name}:${index + 1}: a real value from your .env file or environment`);
  });
}

if (findings.length) {
  console.error(`Possible keys found:\n${findings.map((finding) => `  ${finding}`).join("\n")}\nRemove them. If a real key was ever shared or committed, also replace it with a new one.`);
  process.exitCode = 1;
} else {
  console.log(`No keys found in ${files.length} files.`);
}

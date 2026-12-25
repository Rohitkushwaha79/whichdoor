import { MODELS } from "../models/index.ts";
import type { ModelId, Settings } from "../types.ts";
import { byId, el, outsideLink } from "./dom.ts";

type KeyName = "geminiKey" | "openrouterKey" | "tavilyKey" | "serperKey";

const ABOUT: Record<ModelId, string> = {
  "gemini-3.5-flash-lite": "Recommended. Free, and the fastest in our tests.",
  "gemini-3.1-flash-lite": "Free, and a little slower.",
  "z-ai/glm-5.3:free": "Free through OpenRouter, with about 50 requests a day.",
};

const KEYS: Record<KeyName, { name: string; about: string; url: string; site: string }> = {
  geminiKey: { name: "Gemini key", about: "Runs the Gemini models. ", url: "https://aistudio.google.com/apikey", site: "Get a free key" },
  openrouterKey: { name: "OpenRouter key", about: "Needed only for GLM 5.3. ", url: "https://openrouter.ai/keys", site: "Get a free key" },
  tavilyKey: { name: "Tavily key", about: "Optional. Adds a wider web search, which finds office-based jobs. ", url: "https://app.tavily.com/home", site: "Get a free key" },
  serperKey: { name: "Serper key", about: "Optional. A backup web search for when Tavily runs out. ", url: "https://serper.dev/api-key", site: "Get a free key" },
};

export const modelName = (id: string): string => MODELS.find((model) => model.id === id)?.name ?? id;

/** The name of the key the chosen model needs, or null when it is there. */
export function missingKey(settings: Settings): string | null {
  const needed: KeyName = MODELS.find((model) => model.id === settings.model)?.provider === "openrouter" ? "openrouterKey" : "geminiKey";
  return settings[needed] ? null : KEYS[needed].name;
}

export function buildSettingsForm(): void {
  byId("models").append(...MODELS.map(({ id, name }) => {
    const radio = el("input");
    radio.type = "radio";
    radio.name = "model";
    radio.value = id;
    return el("label", "model", radio, el("span", "", el("strong", "", name), el("span", "help", ABOUT[id])));
  }));

  byId("keys").append(...(Object.keys(KEYS) as KeyName[]).map((id) => {
    const key = KEYS[id];
    const label = el("label", "", key.name);
    label.htmlFor = id;
    const field = el("input");
    Object.assign(field, { id, type: "password", autocomplete: "off", spellcheck: false });
    field.setAttribute("aria-describedby", `${id}-help`);
    const reveal = el("button", "quiet", "Show");
    reveal.type = "button";
    reveal.dataset.reveal = id;
    reveal.setAttribute("aria-label", `Show ${key.name}`);
    const link = outsideLink(key.url, "", key.site);
    link.setAttribute("aria-label", `${key.site} for ${key.name.replace(" key", "")}`);
    const help = el("p", "help", key.about, link);
    help.id = `${id}-help`;
    return el("div", "field", label, el("div", "secret", field, reveal), help);
  }));

  for (const button of document.querySelectorAll<HTMLButtonElement>("[data-reveal]")) {
    button.addEventListener("click", () => {
      const field = byId<HTMLInputElement>(button.dataset.reveal!);
      setRevealed(button, field.type === "password");
    });
  }
}

function setRevealed(button: HTMLButtonElement, show: boolean): void {
  byId<HTMLInputElement>(button.dataset.reveal!).type = show ? "text" : "password";
  button.textContent = show ? "Hide" : "Show";
  button.setAttribute("aria-label", button.getAttribute("aria-label")!.replace(/^\w+/, button.textContent));
}

export function fillSettings(settings: Settings): void {
  for (const id of Object.keys(KEYS) as KeyName[]) byId<HTMLInputElement>(id).value = settings[id];
  for (const radio of document.querySelectorAll<HTMLInputElement>("input[name=model]")) radio.checked = radio.value === settings.model;
  for (const button of document.querySelectorAll<HTMLButtonElement>("[data-reveal]")) setRevealed(button, false);
}

export function readSettings(): Settings {
  const value = (id: KeyName) => byId<HTMLInputElement>(id).value.trim();
  return {
    model: document.querySelector<HTMLInputElement>("input[name=model]:checked")!.value as ModelId,
    geminiKey: value("geminiKey"),
    openrouterKey: value("openrouterKey"),
    tavilyKey: value("tavilyKey"),
    serperKey: value("serperKey"),
  };
}

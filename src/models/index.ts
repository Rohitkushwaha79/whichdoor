import { ModelError, type ModelAdapter, type ModelChoice, type ModelId, type Settings } from "../types.ts";
import { gemini } from "./gemini.ts";
import { openrouter } from "./openrouter.ts";

export type ModelProvider = "gemini" | "openrouter";
export interface ModelInfo { id: ModelId; name: string; provider: ModelProvider }

/** The order is the order of preference: the first is the default, the rest are backups. */
export const MODELS: ModelInfo[] = [
  { id: "gemini-3.5-flash-lite", name: "Gemini 3.5 Flash-Lite", provider: "gemini" },
  { id: "gemini-3.1-flash-lite", name: "Gemini 3.1 Flash-Lite", provider: "gemini" },
  { id: "z-ai/glm-5.3:free", name: "GLM 5.3 (open source)", provider: "openrouter" },
];

const ADAPTERS: Record<ModelProvider, ModelAdapter> = { gemini, openrouter };

/** The chosen model first, then every other model the user has a key for. */
export function modelChoices(settings: Settings): ModelChoice[] {
  const keys: Record<ModelProvider, string> = { gemini: settings.geminiKey.trim(), openrouter: settings.openrouterKey.trim() };
  const chosen = MODELS.find((model) => model.id === settings.model) ?? MODELS[0]!;
  if (!keys[chosen.provider]) {
    const service = chosen.provider === "gemini" ? "a Gemini" : "an OpenRouter";
    throw new ModelError("key", `Add ${service} key in Settings to use ${chosen.name}.`);
  }
  return [chosen, ...MODELS.filter((model) => model !== chosen)]
    .filter((model) => keys[model.provider])
    .map(({ id, name, provider }) => ({ id, name, adapter: ADAPTERS[provider], apiKey: keys[provider] }));
}

import { DEFAULT_IMAGE_MODEL, DEFAULT_TEXT_MODEL } from "./outfit/models";

export interface AppConfig {
  mongodbUri: string | null;
  falKey: string | null;
  hfToken: string | null;
  geminiApiKey: string | null;
  geminiTextModel: string;
  geminiImageModel: string;
  /** Who dresses in outfit mode: auto = Gemini then free Qwen; gemini; free = only Qwen; free-first = Qwen then Gemini. */
  outfitDresser: OutfitDresserMode;
  enableHf: boolean;
  uploadDir: string;
  mockDelayMs: number;
  tryonTimeoutMs: number;
}

function parseIntOr(value: string | undefined, fallback: number, name: string): number {
  if (value === undefined || value.trim() === "") return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) {
    throw new Error(`${name} must be a non-negative integer, got "${value}"`);
  }
  return n;
}

export const OUTFIT_DRESSER_MODES = ["auto", "gemini", "free", "free-first"] as const;
export type OutfitDresserMode = (typeof OUTFIT_DRESSER_MODES)[number];

function parseDresserMode(value: string | undefined): OutfitDresserMode {
  const v = value?.trim().toLowerCase();
  if (!v) return "auto";
  if ((OUTFIT_DRESSER_MODES as readonly string[]).includes(v)) return v as OutfitDresserMode;
  throw new Error(`OUTFIT_DRESSER must be one of ${OUTFIT_DRESSER_MODES.join(", ")}, got "${value}"`);
}

function parseBool(value: string | undefined, fallback: boolean, name: string): boolean {
  const v = value?.trim().toLowerCase();
  if (!v) return fallback;
  if (["1", "true", "yes", "on"].includes(v)) return true;
  if (["0", "false", "no", "off"].includes(v)) return false;
  throw new Error(`${name} must be true or false, got "${value}"`);
}

function emptyToNull(value: string | undefined): string | null {
  const v = value?.trim();
  return v ? v : null;
}

export function loadConfig(env: Record<string, string | undefined> = process.env): AppConfig {
  return {
    mongodbUri: emptyToNull(env.MONGODB_URI),
    falKey: emptyToNull(env.FAL_KEY),
    hfToken: emptyToNull(env.HF_TOKEN),
    geminiApiKey: emptyToNull(env.GEMINI_API_KEY),
    geminiTextModel: emptyToNull(env.GEMINI_TEXT_MODEL) ?? DEFAULT_TEXT_MODEL,
    geminiImageModel: emptyToNull(env.GEMINI_IMAGE_MODEL) ?? DEFAULT_IMAGE_MODEL,
    outfitDresser: parseDresserMode(env.OUTFIT_DRESSER),
    enableHf: parseBool(env.ENABLE_HF_SPACES, true, "ENABLE_HF_SPACES"),
    uploadDir: emptyToNull(env.UPLOAD_DIR) ?? "./uploads",
    mockDelayMs: parseIntOr(env.MOCK_DELAY_MS, 1500, "MOCK_DELAY_MS"),
    tryonTimeoutMs: parseIntOr(env.TRYON_TIMEOUT_MS, 300_000, "TRYON_TIMEOUT_MS"),
  };
}

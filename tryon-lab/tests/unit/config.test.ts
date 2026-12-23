import { describe, expect, it } from "vitest";
import { loadConfig } from "@/lib/config";

describe("loadConfig", () => {
  it("uses defaults for an empty environment", () => {
    expect(loadConfig({})).toEqual({
      mongodbUri: null,
      falKey: null,
      hfToken: null,
      geminiApiKey: null,
      geminiTextModel: "gemini-3.5-flash-lite",
      geminiImageModel: "gemini-3.1-flash-image",
      outfitDresser: "auto",
      enableHf: true,
      uploadDir: "./uploads",
      mockDelayMs: 1500,
      tryonTimeoutMs: 300_000,
    });
  });

  it("reads all values", () => {
    const c = loadConfig({
      MONGODB_URI: "mongodb://x/db",
      FAL_KEY: "key-123",
      HF_TOKEN: "hf_abc",
      GEMINI_API_KEY: "AIza-test",
      GEMINI_TEXT_MODEL: "gemini-x-lite",
      GEMINI_IMAGE_MODEL: "gemini-y-image",
      OUTFIT_DRESSER: "free-first",
      ENABLE_HF_SPACES: "false",
      UPLOAD_DIR: "/data/up",
      MOCK_DELAY_MS: "10",
      TRYON_TIMEOUT_MS: "5000",
    });
    expect(c).toEqual({
      mongodbUri: "mongodb://x/db",
      falKey: "key-123",
      hfToken: "hf_abc",
      geminiApiKey: "AIza-test",
      geminiTextModel: "gemini-x-lite",
      geminiImageModel: "gemini-y-image",
      outfitDresser: "free-first",
      enableHf: false,
      uploadDir: "/data/up",
      mockDelayMs: 10,
      tryonTimeoutMs: 5000,
    });
  });

  it.each(["", "   ", undefined])("treats %j as missing for strings", (v) => {
    const c = loadConfig({ MONGODB_URI: v, FAL_KEY: v, UPLOAD_DIR: v });
    expect(c.mongodbUri).toBeNull();
    expect(c.falKey).toBeNull();
    expect(c.uploadDir).toBe("./uploads");
  });

  it("trims whitespace around the key", () => {
    expect(loadConfig({ FAL_KEY: "  abc  " }).falKey).toBe("abc");
  });

  it.each(["", "  "])("uses default delay for blank %j", (v) => {
    expect(loadConfig({ MOCK_DELAY_MS: v }).mockDelayMs).toBe(1500);
  });

  it("accepts zero delay", () => {
    expect(loadConfig({ MOCK_DELAY_MS: "0" }).mockDelayMs).toBe(0);
  });

  it.each(["abc", "-1", "1.5", "1e400x"])("rejects invalid MOCK_DELAY_MS %j", (v) => {
    expect(() => loadConfig({ MOCK_DELAY_MS: v })).toThrow(/MOCK_DELAY_MS/);
  });

  it.each(["x", "-5", "2.2"])("rejects invalid TRYON_TIMEOUT_MS %j", (v) => {
    expect(() => loadConfig({ TRYON_TIMEOUT_MS: v })).toThrow(/TRYON_TIMEOUT_MS/);
  });

  it.each([
    ["true", true],
    ["TRUE", true],
    ["1", true],
    ["yes", true],
    ["on", true],
    ["false", false],
    ["0", false],
    ["no", false],
    ["Off", false],
    ["", true],
    [undefined, true],
  ])("ENABLE_HF_SPACES=%j → %s", (v, expected) => {
    expect(loadConfig({ ENABLE_HF_SPACES: v }).enableHf).toBe(expected);
  });

  it.each(["maybe", "2", "enable"])("rejects ENABLE_HF_SPACES=%j", (v) => {
    expect(() => loadConfig({ ENABLE_HF_SPACES: v })).toThrow(/ENABLE_HF_SPACES/);
  });

  it("treats a blank HF_TOKEN as missing", () => {
    expect(loadConfig({ HF_TOKEN: "  " }).hfToken).toBeNull();
  });

  it.each(["", "   "])("blank Gemini model names fall back to defaults (%j)", (v) => {
    const c = loadConfig({ GEMINI_TEXT_MODEL: v, GEMINI_IMAGE_MODEL: v });
    expect(c.geminiTextModel).toBe("gemini-3.5-flash-lite");
    expect(c.geminiImageModel).toBe("gemini-3.1-flash-image");
  });

  it("trims the Gemini key", () => {
    expect(loadConfig({ GEMINI_API_KEY: "  AIza  " }).geminiApiKey).toBe("AIza");
  });

  it.each([
    ["auto", "auto"],
    ["GEMINI", "gemini"],
    [" free ", "free"],
    ["free-first", "free-first"],
    ["", "auto"],
    [undefined, "auto"],
  ])("OUTFIT_DRESSER=%j → %s", (v, expected) => {
    expect(loadConfig({ OUTFIT_DRESSER: v }).outfitDresser).toBe(expected);
  });

  it.each(["qwen", "paid", "free_first"])("rejects OUTFIT_DRESSER=%j", (v) => {
    expect(() => loadConfig({ OUTFIT_DRESSER: v })).toThrow(/OUTFIT_DRESSER/);
  });
});

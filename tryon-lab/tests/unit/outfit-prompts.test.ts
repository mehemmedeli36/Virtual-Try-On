import { describe, expect, it } from "vitest";
import {
  ADVICE_INSTRUCTIONS,
  ADVICE_JSON_SCHEMA,
  ANALYSIS_INSTRUCTIONS,
  ANALYSIS_JSON_SCHEMA,
  adviceInput,
  buildDressPrompt,
  parseAdvice,
  parseAnalysis,
  sortByLayer,
} from "@/lib/outfit/prompts";
import { imageModelInfo, IMAGE_MODELS, DEFAULT_IMAGE_MODEL, DEFAULT_TEXT_MODEL } from "@/lib/outfit/models";
import {
  ITEM_TYPES,
  ITEM_TYPE_LABELS,
  LAYER_ORDER,
  MAX_OUTFIT_ITEMS,
  OUTFIT_STAGES,
  STAGE_LABELS,
  type ItemAnalysis,
  type ItemType,
} from "@/lib/outfit/types";

const ID = (n: number) => n.toString(16).padStart(24, "0");

function item(type: ItemType, n = 1, extra: Partial<ItemAnalysis> = {}): ItemAnalysis {
  return {
    imageId: ID(n),
    type,
    name: `Ad ${n}`,
    description: `${type} description ${n}`,
    color: "mavi",
    isClothing: true,
    ...extra,
  };
}

const raw = (type: string, extra: Record<string, unknown> = {}) => ({
  type,
  name: "Mavi köynək",
  description: "light blue cotton shirt",
  color: "mavi",
  isClothing: true,
  ...extra,
});

describe("outfit constants", () => {
  it.each(ITEM_TYPES)("type %s has a label and a layer", (t) => {
    expect(ITEM_TYPE_LABELS[t]).toBeTruthy();
    expect(LAYER_ORDER[t]).toBeGreaterThan(0);
  });

  it("layers are unique", () => {
    expect(new Set(Object.values(LAYER_ORDER)).size).toBe(ITEM_TYPES.length);
  });

  it("dresses inner layers before outer layers", () => {
    expect(LAYER_ORDER.top).toBeLessThan(LAYER_ORDER.outerwear);
    expect(LAYER_ORDER.bottom).toBeLessThan(LAYER_ORDER.shoes);
  });

  it.each(OUTFIT_STAGES)("stage %s has a label", (s) => {
    expect(STAGE_LABELS[s]).toBeTruthy();
  });

  it("allows up to 8 items", () => {
    expect(MAX_OUTFIT_ITEMS).toBe(8);
  });
});

describe("image model info", () => {
  it("defaults are known models", () => {
    expect(DEFAULT_TEXT_MODEL).toBe("gemini-3.5-flash-lite");
    expect(IMAGE_MODELS[DEFAULT_IMAGE_MODEL]).toBeDefined();
  });

  it.each(Object.entries(IMAGE_MODELS))("%s has sane limits", (_m, info) => {
    expect(info.maxItemImages).toBeGreaterThanOrEqual(1);
    expect(info.maxItemImages).toBeLessThanOrEqual(14);
    if (info.costUsd !== null) expect(info.costUsd).toBeGreaterThan(0);
  });

  it("unknown models fall back to 2 references and no price", () => {
    expect(imageModelInfo("some-future-model")).toEqual({ maxItemImages: 2, costUsd: null });
  });

  it.each([
    ["gemini-3.1-flash-image", 10, 0.067],
    ["gemini-2.5-flash-image", 2, 0.039],
    ["gemini-3-pro-image", 6, 0.134],
  ])("%s: %i refs, $%s", (m, refs, cost) => {
    expect(imageModelInfo(m)).toEqual({ maxItemImages: refs, costUsd: cost });
  });
});

describe("analysis instructions and schema", () => {
  it("lists every item type in the instructions", () => {
    for (const t of ITEM_TYPES) expect(ANALYSIS_INSTRUCTIONS).toContain(t);
  });

  it("schema enum matches ITEM_TYPES", () => {
    expect(ANALYSIS_JSON_SCHEMA.properties.items.items.properties.type.enum).toEqual([...ITEM_TYPES]);
  });

  it("schema requires every field", () => {
    expect([...ANALYSIS_JSON_SCHEMA.properties.items.items.required].sort()).toEqual(
      ["color", "description", "isClothing", "name", "type"].sort(),
    );
  });

  it("schema uses lowercase JSON Schema types", () => {
    const text = JSON.stringify(ANALYSIS_JSON_SCHEMA) + JSON.stringify(ADVICE_JSON_SCHEMA);
    expect(text).not.toMatch(/"type":"[A-Z]+"/);
  });
});

describe("parseAnalysis", () => {
  it("pairs items with image ids in order", () => {
    const out = parseAnalysis({ items: [raw("top"), raw("shoes")] }, [ID(1), ID(2)]);
    expect(out.map((i) => [i.imageId, i.type])).toEqual([
      [ID(1), "top"],
      [ID(2), "shoes"],
    ]);
  });

  it("keeps all fields", () => {
    const [out] = parseAnalysis({ items: [raw("hat")] }, [ID(1)]);
    expect(out).toEqual({
      imageId: ID(1),
      type: "hat",
      name: "Mavi köynək",
      description: "light blue cotton shirt",
      color: "mavi",
      isClothing: true,
    });
  });

  it.each([
    ["TOP", "top"],
    [" Shoes ", "shoes"],
    ["sneakers", "other"],
    ["", "other"],
  ])("normalizes type %j → %s", (input, expected) => {
    expect(parseAnalysis({ items: [raw(input)] }, [ID(1)])[0].type).toBe(expected);
  });

  it("trims strings", () => {
    const [out] = parseAnalysis({ items: [raw("top", { name: "  Köynək  ", description: " shirt " })] }, [ID(1)]);
    expect(out.name).toBe("Köynək");
    expect(out.description).toBe("shirt");
  });

  it("defaults missing color and isClothing", () => {
    const [out] = parseAnalysis({ items: [{ type: "top", name: "x", description: "y" }] }, [ID(1)]);
    expect(out.color).toBe("");
    expect(out.isClothing).toBe(true);
  });

  it("keeps isClothing=false", () => {
    expect(parseAnalysis({ items: [raw("other", { isClothing: false })] }, [ID(1)])[0].isClothing).toBe(false);
  });

  it("rejects a count mismatch with a clear message", () => {
    expect(() => parseAnalysis({ items: [raw("top")] }, [ID(1), ID(2)])).toThrow(/2 əşyadan 1-ni/);
  });

  it.each([null, {}, { items: "x" }, { items: [{ type: "top" }] }, { items: [raw("top", { name: "" })] }, "text"])(
    "rejects malformed %j",
    (input) => {
      expect(() => parseAnalysis(input, [ID(1)])).toThrow(/tanıya bilmədi/);
    },
  );
});

describe("sortByLayer", () => {
  it("orders by layer", () => {
    const sorted = sortByLayer([item("shoes", 1), item("hat", 2), item("top", 3), item("outerwear", 4), item("bottom", 5)]);
    expect(sorted.map((i) => i.type)).toEqual(["top", "bottom", "outerwear", "shoes", "hat"]);
  });

  it("is stable for equal layers", () => {
    const sorted = sortByLayer([item("accessory", 1), item("accessory", 2), item("accessory", 3)]);
    expect(sorted.map((i) => i.imageId)).toEqual([ID(1), ID(2), ID(3)]);
  });

  it("does not mutate the input", () => {
    const input = [item("shoes", 1), item("top", 2)];
    sortByLayer(input);
    expect(input.map((i) => i.type)).toEqual(["shoes", "top"]);
  });
});

describe("buildDressPrompt", () => {
  const ref = (i: ItemAnalysis) => `image ${parseInt(i.imageId, 16) + 1}`;

  it("mentions every clothing item with its reference", () => {
    const p = buildDressPrompt([item("top", 1), item("bottom", 2), item("shoes", 3)], ref);
    expect(p).toContain("top description 1 (image 2)");
    expect(p).toContain("bottom description 2 (image 3)");
    expect(p).toContain("shoes description 3 (image 4) — on the feet");
  });

  it("lists items in layer order", () => {
    const p = buildDressPrompt([item("hat", 1), item("top", 2)], ref);
    expect(p.indexOf("top description")).toBeLessThan(p.indexOf("hat description"));
    expect(p).toMatch(/1\. top description/);
    expect(p).toMatch(/2\. hat description/);
  });

  it("skips non-clothing items", () => {
    const p = buildDressPrompt([item("top", 1), item("other", 2, { isClothing: false, description: "a cat" })], ref);
    expect(p).not.toContain("a cat");
  });

  it("throws when nothing is wearable", () => {
    expect(() => buildDressPrompt([item("other", 1, { isClothing: false })], ref)).toThrow(/heç bir geyim/);
    expect(() => buildDressPrompt([], ref)).toThrow(/heç bir geyim/);
  });

  it("asks to keep the person and background", () => {
    const p = buildDressPrompt([item("top")], ref);
    expect(p).toMatch(/face, hair, skin tone, body shape, pose and the background/);
    expect(p).toMatch(/SAME person/);
  });

  it("explains that a dress replaces top and bottom", () => {
    expect(buildDressPrompt([item("dress")], ref)).toMatch(/dress replaces both/);
    expect(buildDressPrompt([item("top")], ref)).not.toMatch(/dress replaces both/);
  });

  it.each(ITEM_TYPES)("has a wear phrase for %s", (t) => {
    const p = buildDressPrompt([item(t)], ref);
    expect(p).toMatch(/ — \S/);
  });

  it("supports collage-style references", () => {
    const items = [item("top", 1), item("shoes", 2)];
    const p = buildDressPrompt(items, (i) => `item ${items.indexOf(i) + 1} in the grid of image 2`);
    expect(p).toContain("(item 2 in the grid of image 2)");
  });
});

describe("advice", () => {
  it("instructions ask for Azerbaijani and forbid body comments", () => {
    expect(ADVICE_INSTRUCTIONS).toMatch(/Azerbaijani/);
    expect(ADVICE_INSTRUCTIONS).toMatch(/do not comment on the person's body/);
  });

  it("adviceInput lists only clothing, in layer order, without ids", () => {
    const text = adviceInput([item("shoes", 1), item("top", 2), item("other", 3, { isClothing: false })]);
    const parsed = JSON.parse(text);
    expect(parsed.items.map((i: { type: string }) => i.type)).toEqual(["top", "shoes"]);
    expect(text).not.toContain(ID(1));
  });

  it("parses a valid answer", () => {
    expect(parseAdvice({ score: 8, summary: "Yaxşıdır", good: ["Rənglər"], improve: ["Kəmər"] })).toEqual({
      score: 8,
      summary: "Yaxşıdır",
      good: ["Rənglər"],
      improve: ["Kəmər"],
    });
  });

  it.each([
    [7.4, 7],
    [7.6, 8],
    ["9", 9],
  ])("normalizes score %j → %i", (score, expected) => {
    expect(parseAdvice({ score, summary: "x" }).score).toBe(expected);
  });

  it("defaults the lists", () => {
    expect(parseAdvice({ score: 5, summary: "x" })).toMatchObject({ good: [], improve: [] });
  });

  it("keeps at most 3 points each", () => {
    const a = parseAdvice({ score: 5, summary: "x", good: ["a", "b", "c", "d"], improve: ["1", "2", "3", "4", "5"] });
    expect(a.good).toHaveLength(3);
    expect(a.improve).toHaveLength(3);
  });

  it.each([{ score: 0, summary: "x" }, { score: 11, summary: "x" }, { score: 5 }, { score: 5, summary: "" }, null, "x", { score: "abc", summary: "x" }])(
    "rejects %j",
    (input) => {
      expect(() => parseAdvice(input)).toThrow(/məsləhəti/);
    },
  );
});

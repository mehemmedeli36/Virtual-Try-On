import { describe, expect, it } from "vitest";
import { CATEGORIES } from "@/lib/domain";
import { FAL_MODELS, FASHN_CATEGORY, FLUX_PROMPT, pickImageUrl } from "@/lib/providers/fal/models";

const P = "data:image/jpeg;base64,PERSON";
const G = "data:image/jpeg;base64,GARMENT";
const model = (id: string) => {
  const m = FAL_MODELS.find((x) => x.id === id);
  if (!m) throw new Error(`missing model ${id}`);
  return m;
};

describe("FAL_MODELS registry", () => {
  it("has unique ids", () => {
    expect(new Set(FAL_MODELS.map((m) => m.id)).size).toBe(FAL_MODELS.length);
  });

  it("has unique endpoints", () => {
    expect(new Set(FAL_MODELS.map((m) => m.endpoint)).size).toBe(FAL_MODELS.length);
  });

  it.each(FAL_MODELS.map((m) => [m.id, m] as const))("%s has a sane definition", (_id, m) => {
    expect(m.id.startsWith("fal-")).toBe(true);
    expect(m.endpoint).toMatch(/^fal-ai\/[a-z0-9./-]+$/);
    expect(m.label.length).toBeGreaterThan(2);
    expect(m.description.length).toBeGreaterThan(5);
    expect(m.estimatedCostUsd).toBeGreaterThan(0);
    expect(m.estimatedCostUsd).toBeLessThan(1);
    expect(m.supportedCategories.length).toBeGreaterThan(0);
  });

  it("does not include the deprecated Kling endpoint", () => {
    expect(FAL_MODELS.some((m) => m.endpoint.includes("kling"))).toBe(false);
  });

  it("does not include the removed Leffa endpoint (fal returns 404)", () => {
    expect(FAL_MODELS.some((m) => m.endpoint.includes("leffa"))).toBe(false);
  });

  it("contains the three working models", () => {
    expect(FAL_MODELS.map((m) => m.id)).toEqual(["fal-fashn-v1.6", "fal-flux-vto", "fal-image-apps-v2"]);
  });

  const cases = FAL_MODELS.flatMap((m) => m.supportedCategories.map((c) => [m.id, c] as const));
  it.each(cases)("%s builds a JSON-serializable input for %s that contains both images", (id, category) => {
    const input = model(id).buildInput(P, G, category);
    const text = JSON.stringify(input);
    expect(text).toContain("PERSON");
    expect(text).toContain("GARMENT");
    expect(JSON.parse(text)).toEqual(input);
  });

  it.each(cases)("%s never swaps person and garment for %s", (id, category) => {
    const input = model(id).buildInput(P, G, category);
    const personField = Object.entries(input).find(([, v]) => v === P)?.[0] ?? "";
    const garmentField = Object.entries(input).find(([, v]) => v === G)?.[0] ?? "";
    expect(personField).toMatch(/model|human|person/);
    expect(garmentField).toMatch(/garment|clothing/);
  });
});

describe("FASHN v1.6 input", () => {
  const m = model("fal-fashn-v1.6");
  it("uses the documented endpoint", () => expect(m.endpoint).toBe("fal-ai/fashn/tryon/v1.6"));
  it.each(CATEGORIES)("maps category %s", (c) => {
    expect(m.buildInput(P, G, c).category).toBe(FASHN_CATEGORY[c]);
  });
  it("uses the documented field names", () => {
    const input = m.buildInput(P, G, "top");
    expect(input.model_image).toBe(P);
    expect(input.garment_image).toBe(G);
    expect(input.num_samples).toBe(1);
    expect(["performance", "balanced", "quality"]).toContain(input.mode);
    expect(["auto", "model", "flat-lay"]).toContain(input.garment_photo_type);
  });
  it("category values are the documented enum", () => {
    expect(Object.values(FASHN_CATEGORY).sort()).toEqual(["bottoms", "one-pieces", "tops"]);
  });
});

describe("FLUX VTO input", () => {
  const m = model("fal-flux-vto");
  it.each(CATEGORIES)("sends the category prompt for %s", (c) => {
    expect(m.buildInput(P, G, c).prompt).toBe(FLUX_PROMPT[c]);
  });
  it("prompts are distinct and mention keeping the person", () => {
    expect(new Set(Object.values(FLUX_PROMPT)).size).toBe(3);
    for (const p of Object.values(FLUX_PROMPT)) expect(p).toMatch(/unchanged/);
  });
});

describe("Image Apps v2 input", () => {
  const m = model("fal-image-apps-v2");
  it("uses person_image_url / clothing_image_url and a fashion aspect ratio", () => {
    const input = m.buildInput(P, G, "bottom");
    expect(input.person_image_url).toBe(P);
    expect(input.clothing_image_url).toBe(G);
    expect(input.aspect_ratio).toEqual({ ratio: "3:4" });
    expect(input.preserve_pose).toBe(true);
  });
  it("input does not depend on category (model has no category field)", () => {
    expect(m.buildInput(P, G, "top")).toEqual(m.buildInput(P, G, "full"));
  });
});

describe("pickImageUrl", () => {
  it("reads images[0].url", () => {
    expect(pickImageUrl({ images: [{ url: "https://a" }, { url: "https://b" }] })).toBe("https://a");
  });
  it("reads image.url", () => {
    expect(pickImageUrl({ image: { url: "https://single" } })).toBe("https://single");
  });
  it("prefers images over image", () => {
    expect(pickImageUrl({ images: [{ url: "https://many" }], image: { url: "https://one" } })).toBe("https://many");
  });
  it("falls back to image when images is empty", () => {
    expect(pickImageUrl({ images: [], image: { url: "https://one" } })).toBe("https://one");
  });
  it.each([null, undefined, {}, { images: [] }, { images: [{}] }, { image: {} }, { image: { url: "" } }, { image: { url: 5 } }, "str"])(
    "throws for %j",
    (out) => {
      expect(() => pickImageUrl(out)).toThrow(/no image URL/);
    },
  );
});

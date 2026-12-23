import { z } from "zod";
import { ITEM_TYPES, LAYER_ORDER, type ItemAnalysis, type ItemType, type OutfitAdvice } from "./types";

// ---------------------------------------------------------------- step 2: recognize items

export const ANALYSIS_INSTRUCTIONS = `You are a fashion assistant. You get several product photos, numbered in order (image 1, image 2, ...).
For EACH image return one object, in the same order, describing the single main item in it:
- type: one of ${ITEM_TYPES.join(", ")} ("outerwear" = jackets, blazers, coats; "top" = shirts, t-shirts, sweaters; "dress" = dresses and jumpsuits; "bottom" = trousers, jeans, shorts, skirts)
- name: a short name in Azerbaijani (e.g. "Mavi pambıq köynək")
- description: a short, precise English description for an image model: color, material, pattern, cut, notable details (logos, prints)
- color: the main color in Azerbaijani
- isClothing: false if the image does not show a wearable item
If one photo shows a person wearing several items, describe only the most prominent item.
Return only JSON that matches the schema.`;

/** JSON schema (lowercase JSON Schema types) for the analysis response. */
export const ANALYSIS_JSON_SCHEMA = {
  type: "object",
  properties: {
    items: {
      type: "array",
      items: {
        type: "object",
        properties: {
          type: { type: "string", enum: [...ITEM_TYPES] },
          name: { type: "string" },
          description: { type: "string" },
          color: { type: "string" },
          isClothing: { type: "boolean" },
        },
        required: ["type", "name", "description", "color", "isClothing"],
      },
    },
  },
  required: ["items"],
} as const;

const analyzedItemSchema = z.object({
  type: z
    .string()
    .transform((t) => t.trim().toLowerCase())
    .pipe(z.enum(ITEM_TYPES).catch("other")),
  name: z.string().trim().min(1).max(200),
  description: z.string().trim().min(1).max(500),
  color: z.string().trim().max(100).default(""),
  isClothing: z.boolean().default(true),
});

export const analysisResponseSchema = z.object({ items: z.array(analyzedItemSchema) });

/**
 * Validates the model's analysis and pairs it with the image ids.
 * Throws if the model returned a different number of items than images.
 */
export function parseAnalysis(raw: unknown, imageIds: string[]): ItemAnalysis[] {
  const parsed = analysisResponseSchema.safeParse(raw);
  if (!parsed.success) throw new Error("AI əşyaları tanıya bilmədi (cavab gözlənilən formatda deyil).");
  const items = parsed.data.items;
  if (items.length !== imageIds.length) {
    throw new Error(`AI ${imageIds.length} əşyadan ${items.length}-ni tanıdı. Yenidən cəhd edin.`);
  }
  return items.map((item, i) => ({ imageId: imageIds[i], ...item }));
}

// ---------------------------------------------------------------- step 3: dress the person

export function sortByLayer<T extends { type: ItemType }>(items: T[]): T[] {
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => LAYER_ORDER[a.item.type] - LAYER_ORDER[b.item.type] || a.index - b.index)
    .map((x) => x.item);
}

const WEAR_VERB: Record<ItemType, string> = {
  hat: "on the head",
  outerwear: "as the outer layer",
  top: "as the top",
  dress: "as the dress",
  bottom: "as the trousers/skirt",
  shoes: "on the feet",
  bag: "carried naturally",
  accessory: "worn naturally",
  other: "worn naturally",
};

/**
 * Builds the English instruction for the image model.
 * `references[i]` tells which input image shows item i (1-based, the person is image 1).
 */
export function buildDressPrompt(items: ItemAnalysis[], referenceOf: (item: ItemAnalysis) => string): string {
  const clothing = sortByLayer(items.filter((i) => i.isClothing));
  if (clothing.length === 0) throw new Error("Geyindirmək üçün heç bir geyim tanınmadı.");
  const lines = clothing.map((item, i) => `${i + 1}. ${item.description} (${referenceOf(item)}) — ${WEAR_VERB[item.type]}`);
  const replacesTop = clothing.some((i) => i.type === "dress");
  return [
    "Image 1 is a photo of a person. The other images show clothing items.",
    "Create a photorealistic image of the SAME person wearing these items:",
    ...lines,
    "Rules:",
    "- Keep the person's face, hair, skin tone, body shape, pose and the background exactly the same.",
    "- Reproduce each item faithfully: exact color, pattern, material, logos and details.",
    "- Items that are not listed (and are covered by the new ones) are replaced; keep everything else as it is.",
    replacesTop ? "- The dress replaces both the current top and bottom." : "- Make the layers sit naturally on the body.",
    "- Natural fit, realistic folds and lighting that matches the original photo.",
    "- Output only the edited photo, same framing as image 1.",
  ].join("\n");
}

// ---------------------------------------------------------------- step 4: advice

export const ADVICE_INSTRUCTIONS = `You are a friendly, honest stylist. You get a JSON list of clothing items that one person plans to wear together.
Judge only the clothes (colors, styles, formality, season); do not comment on the person's body or appearance.
Answer in Azerbaijani with JSON:
- score: integer 1–10, how well the items work together
- summary: one or two sentences
- good: up to 3 short points that work well
- improve: up to 3 short, concrete suggestions (e.g. "Qəhvəyi ayaqqabı bu kostyumla daha yaxşı uyğunlaşar")
Return only JSON that matches the schema.`;

export const ADVICE_JSON_SCHEMA = {
  type: "object",
  properties: {
    score: { type: "integer", minimum: 1, maximum: 10 },
    summary: { type: "string" },
    good: { type: "array", items: { type: "string" } },
    improve: { type: "array", items: { type: "string" } },
  },
  required: ["score", "summary", "good", "improve"],
} as const;

const adviceSchema = z.object({
  score: z.coerce
    .number()
    .transform((n) => Math.round(n))
    .pipe(z.number().int().min(1).max(10)),
  summary: z.string().trim().min(1).max(1000),
  good: z.array(z.string().trim().min(1).max(300)).default([]),
  improve: z.array(z.string().trim().min(1).max(300)).default([]),
});

export function parseAdvice(raw: unknown): OutfitAdvice {
  const parsed = adviceSchema.safeParse(raw);
  if (!parsed.success) throw new Error("AI məsləhəti gözlənilən formatda deyil.");
  return { ...parsed.data, good: parsed.data.good.slice(0, 3), improve: parsed.data.improve.slice(0, 3) };
}

/** What the stylist sees: only clothing facts, no image ids. */
export function adviceInput(items: ItemAnalysis[]): string {
  const list = sortByLayer(items.filter((i) => i.isClothing)).map((i) => ({
    type: i.type,
    name: i.name,
    color: i.color,
    description: i.description,
  }));
  return JSON.stringify({ items: list });
}

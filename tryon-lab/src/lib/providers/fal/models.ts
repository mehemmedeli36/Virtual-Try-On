import type { Category } from "../../domain";

/**
 * fal.ai try-on models. Field names and prices come from each model's page on fal.ai
 * (checked December 2026). If a model changes its schema, fix it here only.
 *
 * Removed: Kling Kolors (deprecated on fal) and Leffa (API returns 404 "Application not found", Dec 2026).
 *
 * Costs are estimates for one ~0.8 MP image; real billing may differ slightly.
 */
export interface FalModelDef {
  id: string;
  label: string;
  description: string;
  endpoint: string;
  estimatedCostUsd: number;
  supportedCategories: readonly Category[];
  buildInput(personUri: string, garmentUri: string, category: Category): Record<string, unknown>;
  extractImageUrl(output: unknown): string;
}

type FileLike = { url?: unknown };

/** Reads `images[0].url` or `image.url` from a fal output. */
export function pickImageUrl(output: unknown): string {
  const o = (output ?? {}) as { images?: FileLike[]; image?: FileLike };
  const candidate = Array.isArray(o.images) && o.images.length > 0 ? o.images[0]?.url : o.image?.url;
  if (typeof candidate !== "string" || candidate.length === 0) {
    throw new Error("Model output has no image URL");
  }
  return candidate;
}

export const FASHN_CATEGORY: Record<Category, string> = {
  top: "tops",
  bottom: "bottoms",
  full: "one-pieces",
};

export const FLUX_PROMPT: Record<Category, string> = {
  top: "The person wears the garment as their top. Keep the person, pose, face and background unchanged.",
  bottom: "The person wears the garment as their trousers or skirt. Keep the person, pose, face and background unchanged.",
  full: "The person wears the garment as a full outfit or dress. Keep the person, pose, face and background unchanged.",
};

export const FAL_MODELS: readonly FalModelDef[] = [
  {
    id: "fal-fashn-v1.6",
    label: "FASHN v1.6",
    description: "Ixtisaslaşmış try-on modeli, yazı və naxışları yaxşı saxlayır.",
    endpoint: "fal-ai/fashn/tryon/v1.6",
    estimatedCostUsd: 0.075,
    supportedCategories: ["top", "bottom", "full"],
    buildInput: (personUri, garmentUri, category) => ({
      model_image: personUri,
      garment_image: garmentUri,
      category: FASHN_CATEGORY[category],
      mode: "balanced",
      garment_photo_type: "auto",
      num_samples: 1,
      output_format: "jpeg",
    }),
    extractImageUrl: pickImageUrl,
  },
  {
    id: "fal-flux-vto",
    label: "FLUX Virtual Try-On Pro",
    description: "Ümumi FLUX modeli, prompt ilə idarə olunur.",
    endpoint: "fal-ai/flux-pro/v1/vto",
    estimatedCostUsd: 0.05,
    supportedCategories: ["top", "bottom", "full"],
    buildInput: (personUri, garmentUri, category) => ({
      prompt: FLUX_PROMPT[category],
      human_image_url: personUri,
      garment_image_url: garmentUri,
      output_format: "jpeg",
    }),
    extractImageUrl: pickImageUrl,
  },
  {
    id: "fal-image-apps-v2",
    label: "Image Apps v2 Try-On",
    description: "Ən ucuz variant; kateqoriya seçimi yoxdur, model özü təyin edir.",
    endpoint: "fal-ai/image-apps-v2/virtual-try-on",
    estimatedCostUsd: 0.04,
    supportedCategories: ["top", "bottom", "full"],
    buildInput: (personUri, garmentUri) => ({
      person_image_url: personUri,
      clothing_image_url: garmentUri,
      preserve_pose: true,
      aspect_ratio: { ratio: "3:4" },
    }),
    extractImageUrl: pickImageUrl,
  },
];

/**
 * Known Gemini image models: how many item reference images they take next to the person photo,
 * and the approximate price of one 1K output image (Google AI pricing page, December 2026).
 * Unknown models fall back to 2 references (more items go into one collage) and no price.
 */
export interface ImageModelInfo {
  maxItemImages: number;
  costUsd: number | null;
}

export const IMAGE_MODELS: Record<string, ImageModelInfo> = {
  "gemini-3.1-flash-image": { maxItemImages: 10, costUsd: 0.067 },
  "gemini-nano-banana-2.1": { maxItemImages: 10, costUsd: null },
  "gemini-3-pro-image": { maxItemImages: 6, costUsd: 0.134 },
  "gemini-2.5-flash-image": { maxItemImages: 2, costUsd: 0.039 },
};

export const DEFAULT_TEXT_MODEL = "gemini-3.5-flash-lite";
export const DEFAULT_IMAGE_MODEL = "gemini-3.1-flash-image";

export function imageModelInfo(model: string): ImageModelInfo {
  return IMAGE_MODELS[model] ?? { maxItemImages: 2, costUsd: null };
}

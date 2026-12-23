/** Outfit mode: one person photo + several item photos → recognized items, a dressed image and styling advice. */

export const ITEM_TYPES = ["hat", "outerwear", "top", "dress", "bottom", "shoes", "bag", "accessory", "other"] as const;
export type ItemType = (typeof ITEM_TYPES)[number];

export const ITEM_TYPE_LABELS: Record<ItemType, string> = {
  hat: "Papaq / şapka",
  outerwear: "Üst geyim (pencək, palto)",
  top: "Kofta / köynək",
  dress: "Don / kombinezon",
  bottom: "Şalvar / ətək",
  shoes: "Ayaqqabı",
  bag: "Çanta",
  accessory: "Aksesuar",
  other: "Digər",
};

/** Dressing order, inside → out and top → bottom; also the order items are described to the image model. */
export const LAYER_ORDER: Record<ItemType, number> = {
  top: 1,
  dress: 2,
  bottom: 3,
  outerwear: 4,
  shoes: 5,
  hat: 6,
  bag: 7,
  accessory: 8,
  other: 9,
};

export const MAX_OUTFIT_ITEMS = 8;

export interface ItemAnalysis {
  imageId: string;
  type: ItemType;
  /** Short Azerbaijani name, e.g. "Mavi pambıq köynək". */
  name: string;
  /** Short English description used in the image prompt, e.g. "light blue cotton button-up shirt". */
  description: string;
  color: string;
  isClothing: boolean;
}

export interface OutfitAdvice {
  /** 1–10 how well the items work together. */
  score: number;
  summary: string;
  good: string[];
  improve: string[];
}

export const OUTFIT_STAGES = ["queued", "analyzing", "dressing", "done"] as const;
export type OutfitStage = (typeof OUTFIT_STAGES)[number];

export const OUTFIT_STATUSES = ["pending", "processing", "completed", "failed"] as const;
export type OutfitStatus = (typeof OUTFIT_STATUSES)[number];

export interface OutfitRecord {
  id: string;
  personImageId: string;
  itemImageIds: string[];
  status: OutfitStatus;
  stage: OutfitStage;
  items: ItemAnalysis[] | null;
  /** The prompt sent to the image model, kept for debugging and comparison. */
  prompt: string | null;
  imageModel: string | null;
  resultImageId: string | null;
  /** Set when only the dressing step failed (e.g. image model needs billing); analysis and advice may still exist. */
  dressError: string | null;
  advice: OutfitAdvice | null;
  /** Set when only the advice step failed. */
  adviceError: string | null;
  /** Fatal error (e.g. items could not be recognized); status is then "failed". */
  error: string | null;
  durationMs: number | null;
  costUsd: number | null;
  createdAt: Date;
  updatedAt: Date;
}

export const STAGE_LABELS: Record<OutfitStage, string> = {
  queued: "Növbədə",
  analyzing: "Əşyalar tanınır…",
  dressing: "Geyindirilir və məsləhət hazırlanır…",
  done: "Hazırdır",
};

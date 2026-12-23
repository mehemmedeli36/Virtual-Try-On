/** Shared domain types and constants. Keep this file free of server-only imports. */

export const CATEGORIES = ["top", "bottom", "full"] as const;
export type Category = (typeof CATEGORIES)[number];

export const CATEGORY_LABELS: Record<Category, string> = {
  top: "Üst geyim",
  bottom: "Alt geyim",
  full: "Tam geyim (don, kombinezon)",
};

export const IMAGE_KINDS = ["person", "garment", "result"] as const;
export type ImageKind = (typeof IMAGE_KINDS)[number];

export const TRYON_STATUSES = ["pending", "processing", "completed", "failed"] as const;
export type TryOnStatus = (typeof TRYON_STATUSES)[number];

/** Criteria the user scores each result on (1–5). */
export const CRITERIA = ["garment", "identity", "fit", "artifacts", "background"] as const;
export type Criterion = (typeof CRITERIA)[number];

export const CRITERIA_LABELS: Record<Criterion, string> = {
  garment: "Geyimin detalları (rəng, naxış, loqo)",
  identity: "Şəxs qorunub (üz, saç, bədən)",
  fit: "Oturuş (bədənə və pozaya uyğun)",
  artifacts: "Artefakt yoxdur (əllər, kənarlar)",
  background: "Arxa fon qorunub",
};

export interface Rating {
  /** Overall score 1–5. */
  overall: number;
  /** Optional per-criterion scores 1–5. */
  criteria: Partial<Record<Criterion, number>>;
  note: string;
  ratedAt: Date;
}

export interface ImageRecord {
  id: string;
  kind: ImageKind;
  storageKey: string;
  mimeType: string;
  width: number;
  height: number;
  sizeBytes: number;
  sha256: string;
  createdAt: Date;
}

export interface TryOnRecord {
  id: string;
  /** Groups the try-ons started by one "Sına" click (same inputs, several providers). */
  batchId: string;
  personImageId: string;
  garmentImageId: string;
  category: Category;
  providerId: string;
  status: TryOnStatus;
  resultImageId: string | null;
  error: string | null;
  durationMs: number | null;
  costUsd: number | null;
  rating: Rating | null;
  createdAt: Date;
  updatedAt: Date;
}

/** Allowed status transitions. Anything else is a bug. */
export const STATUS_TRANSITIONS: Record<TryOnStatus, readonly TryOnStatus[]> = {
  pending: ["processing", "failed"],
  processing: ["completed", "failed"],
  completed: [],
  failed: [],
};

export function canTransition(from: TryOnStatus, to: TryOnStatus): boolean {
  return STATUS_TRANSITIONS[from].includes(to);
}

export function isFinalStatus(status: TryOnStatus): boolean {
  return status === "completed" || status === "failed";
}

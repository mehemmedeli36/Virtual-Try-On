import type { Category, ImageRecord, Rating, TryOnRecord, TryOnStatus } from "../domain";
import type { OutfitRecord, OutfitStatus } from "../outfit/types";

export type NewImage = Omit<ImageRecord, "id" | "createdAt">;

export interface NewTryOn {
  batchId: string;
  personImageId: string;
  garmentImageId: string;
  category: Category;
  providerId: string;
}

export type TryOnPatch = Partial<
  Pick<TryOnRecord, "status" | "resultImageId" | "error" | "durationMs" | "costUsd" | "rating">
>;

export interface TryOnFilter {
  providerId?: string;
  batchId?: string;
  status?: TryOnStatus;
  rated?: boolean;
  limit?: number;
}

export interface NewOutfit {
  personImageId: string;
  itemImageIds: string[];
}

export type OutfitPatch = Partial<
  Pick<
    OutfitRecord,
    | "status"
    | "stage"
    | "items"
    | "prompt"
    | "imageModel"
    | "resultImageId"
    | "dressError"
    | "advice"
    | "adviceError"
    | "error"
    | "durationMs"
    | "costUsd"
  >
>;

export interface Repository {
  createImage(data: NewImage): Promise<ImageRecord>;
  getImage(id: string): Promise<ImageRecord | null>;

  createTryOns(items: NewTryOn[]): Promise<TryOnRecord[]>;
  getTryOn(id: string): Promise<TryOnRecord | null>;
  getTryOns(ids: string[]): Promise<TryOnRecord[]>;
  /** Newest first. */
  listTryOns(filter?: TryOnFilter): Promise<TryOnRecord[]>;
  /**
   * Applies the patch. If `expectedStatus` is given, the update only happens when the
   * current status matches (atomic "claim"); otherwise returns null.
   */
  updateTryOn(id: string, patch: TryOnPatch, expectedStatus?: TryOnStatus): Promise<TryOnRecord | null>;
  setRating(id: string, rating: Rating): Promise<TryOnRecord | null>;

  createOutfit(data: NewOutfit): Promise<OutfitRecord>;
  getOutfit(id: string): Promise<OutfitRecord | null>;
  /** Newest first. */
  listOutfits(limit?: number, status?: OutfitStatus): Promise<OutfitRecord[]>;
  /** Same conditional semantics as updateTryOn. */
  updateOutfit(id: string, patch: OutfitPatch, expectedStatus?: OutfitStatus): Promise<OutfitRecord | null>;
}

export const ID_PATTERN = /^[a-f0-9]{24}$/;

export function isValidId(id: unknown): id is string {
  return typeof id === "string" && ID_PATTERN.test(id);
}

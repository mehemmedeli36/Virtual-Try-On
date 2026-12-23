import { randomBytes } from "node:crypto";
import type { ImageRecord, Rating, TryOnRecord, TryOnStatus } from "../domain";
import type { OutfitRecord, OutfitStatus } from "../outfit/types";
import {
  isValidId,
  type NewImage,
  type NewOutfit,
  type NewTryOn,
  type OutfitPatch,
  type Repository,
  type TryOnFilter,
  type TryOnPatch,
} from "./types";

export function newId(): string {
  return randomBytes(12).toString("hex");
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

/** Repository kept in memory. Used in tests and when MONGODB_URI is empty. */
export class MemoryRepository implements Repository {
  private readonly images = new Map<string, ImageRecord>();
  private readonly tryons = new Map<string, TryOnRecord>();
  private readonly outfits = new Map<string, OutfitRecord>();
  private clock: () => Date;
  private seq = 0;

  constructor(clock: () => Date = () => new Date()) {
    this.clock = clock;
  }

  /** Strictly increasing timestamps so "newest first" is stable even within one millisecond. */
  private now(): Date {
    const base = this.clock().getTime();
    this.seq = Math.max(this.seq + 1, base);
    return new Date(this.seq);
  }

  async createImage(data: NewImage): Promise<ImageRecord> {
    const record: ImageRecord = { ...data, id: newId(), createdAt: this.now() };
    this.images.set(record.id, record);
    return clone(record);
  }

  async getImage(id: string): Promise<ImageRecord | null> {
    if (!isValidId(id)) return null;
    const r = this.images.get(id);
    return r ? clone(r) : null;
  }

  async createTryOns(items: NewTryOn[]): Promise<TryOnRecord[]> {
    const created: TryOnRecord[] = [];
    for (const item of items) {
      const now = this.now();
      const record: TryOnRecord = {
        ...item,
        id: newId(),
        status: "pending",
        resultImageId: null,
        error: null,
        durationMs: null,
        costUsd: null,
        rating: null,
        createdAt: now,
        updatedAt: now,
      };
      this.tryons.set(record.id, record);
      created.push(clone(record));
    }
    return created;
  }

  async getTryOn(id: string): Promise<TryOnRecord | null> {
    if (!isValidId(id)) return null;
    const r = this.tryons.get(id);
    return r ? clone(r) : null;
  }

  async getTryOns(ids: string[]): Promise<TryOnRecord[]> {
    const out: TryOnRecord[] = [];
    for (const id of ids) {
      const r = await this.getTryOn(id);
      if (r) out.push(r);
    }
    return out;
  }

  async listTryOns(filter: TryOnFilter = {}): Promise<TryOnRecord[]> {
    let list = [...this.tryons.values()];
    if (filter.providerId) list = list.filter((t) => t.providerId === filter.providerId);
    if (filter.batchId) list = list.filter((t) => t.batchId === filter.batchId);
    if (filter.status) list = list.filter((t) => t.status === filter.status);
    if (filter.rated !== undefined) list = list.filter((t) => (t.rating !== null) === filter.rated);
    list.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    if (filter.limit !== undefined) list = list.slice(0, filter.limit);
    return list.map(clone);
  }

  async updateTryOn(id: string, patch: TryOnPatch, expectedStatus?: TryOnStatus): Promise<TryOnRecord | null> {
    if (!isValidId(id)) return null;
    const current = this.tryons.get(id);
    if (!current) return null;
    if (expectedStatus && current.status !== expectedStatus) return null;
    const updated: TryOnRecord = { ...current, ...patch, updatedAt: this.now() };
    this.tryons.set(id, updated);
    return clone(updated);
  }

  async setRating(id: string, rating: Rating): Promise<TryOnRecord | null> {
    return this.updateTryOn(id, { rating });
  }

  async createOutfit(data: NewOutfit): Promise<OutfitRecord> {
    const now = this.now();
    const record: OutfitRecord = {
      id: newId(),
      personImageId: data.personImageId,
      itemImageIds: [...data.itemImageIds],
      status: "pending",
      stage: "queued",
      items: null,
      prompt: null,
      imageModel: null,
      resultImageId: null,
      dressError: null,
      advice: null,
      adviceError: null,
      error: null,
      durationMs: null,
      costUsd: null,
      createdAt: now,
      updatedAt: now,
    };
    this.outfits.set(record.id, record);
    return clone(record);
  }

  async getOutfit(id: string): Promise<OutfitRecord | null> {
    if (!isValidId(id)) return null;
    const r = this.outfits.get(id);
    return r ? clone(r) : null;
  }

  async listOutfits(limit = 100, status?: OutfitStatus): Promise<OutfitRecord[]> {
    return [...this.outfits.values()]
      .filter((o) => !status || o.status === status)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(0, limit)
      .map(clone);
  }

  async updateOutfit(id: string, patch: OutfitPatch, expectedStatus?: OutfitStatus): Promise<OutfitRecord | null> {
    if (!isValidId(id)) return null;
    const current = this.outfits.get(id);
    if (!current) return null;
    if (expectedStatus && current.status !== expectedStatus) return null;
    const updated: OutfitRecord = { ...current, ...structuredClone(patch), updatedAt: this.now() };
    this.outfits.set(id, updated);
    return clone(updated);
  }
}

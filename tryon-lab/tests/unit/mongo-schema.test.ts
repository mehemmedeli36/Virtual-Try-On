import mongoose from "mongoose";
import { describe, expect, it } from "vitest";
import { imageSchema, toImageRecord, toTryOnRecord, tryonSchema } from "@/lib/repo/mongo";

// Models on a connection that is never opened: enough for schema validation, no database needed.
const conn = mongoose.createConnection();
const Image = conn.model("ImageTest", imageSchema);
const TryOn = conn.model("TryOnTest", tryonSchema);

const validImage = {
  kind: "person",
  storageKey: "0b9c2c8e-6d2f-4c9a-9a3e-1f2b3c4d5e6f.jpg",
  mimeType: "image/jpeg",
  width: 600,
  height: 800,
  sizeBytes: 1000,
  sha256: "a".repeat(64),
};

const validTryOn = {
  batchId: "b",
  personImageId: "a".repeat(24),
  garmentImageId: "b".repeat(24),
  category: "top",
  providerId: "mock",
};

describe("imageSchema", () => {
  it("accepts a valid image", () => {
    expect(new Image(validImage).validateSync()).toBeUndefined();
  });

  it.each(["kind", "storageKey", "mimeType", "width", "height", "sizeBytes", "sha256"])("requires %s", (field) => {
    const data: Record<string, unknown> = { ...validImage };
    delete data[field];
    expect(new Image(data).validateSync()?.errors[field]).toBeDefined();
  });

  it.each(["avatar", ""])("rejects kind %j", (kind) => {
    expect(new Image({ ...validImage, kind }).validateSync()?.errors.kind).toBeDefined();
  });

  it.each([0, -5])("rejects width %s", (width) => {
    expect(new Image({ ...validImage, width }).validateSync()?.errors.width).toBeDefined();
  });

  it("rejects a malformed sha256", () => {
    expect(new Image({ ...validImage, sha256: "xyz" }).validateSync()?.errors.sha256).toBeDefined();
  });
});

describe("tryonSchema", () => {
  it("accepts a valid record and defaults status to pending", () => {
    const doc = new TryOn(validTryOn);
    expect(doc.validateSync()).toBeUndefined();
    expect(doc.get("status")).toBe("pending");
    expect(doc.get("rating")).toBeNull();
    expect(doc.get("resultImageId")).toBeNull();
  });

  it.each(["batchId", "personImageId", "garmentImageId", "category", "providerId"])("requires %s", (field) => {
    const data: Record<string, unknown> = { ...validTryOn };
    delete data[field];
    expect(new TryOn(data).validateSync()?.errors[field]).toBeDefined();
  });

  it.each(["shoes", "TOP"])("rejects category %s", (category) => {
    expect(new TryOn({ ...validTryOn, category }).validateSync()?.errors.category).toBeDefined();
  });

  it("rejects an unknown status", () => {
    expect(new TryOn({ ...validTryOn, status: "done" }).validateSync()?.errors.status).toBeDefined();
  });

  it("rejects a negative duration and cost", () => {
    const errors = new TryOn({ ...validTryOn, durationMs: -1, costUsd: -0.1 }).validateSync()?.errors;
    expect(errors?.durationMs).toBeDefined();
    expect(errors?.costUsd).toBeDefined();
  });

  it("accepts a full rating", () => {
    const doc = new TryOn({
      ...validTryOn,
      rating: { overall: 4, criteria: { garment: 5, fit: 1 }, note: "ok", ratedAt: new Date() },
    });
    expect(doc.validateSync()).toBeUndefined();
  });

  it.each([0, 6])("rejects overall rating %s", (overall) => {
    const doc = new TryOn({ ...validTryOn, rating: { overall, ratedAt: new Date() } });
    expect(doc.validateSync()).toBeDefined();
  });

  it("rejects an out of range criterion", () => {
    const doc = new TryOn({ ...validTryOn, rating: { overall: 3, criteria: { fit: 7 }, ratedAt: new Date() } });
    expect(doc.validateSync()).toBeDefined();
  });

  it("requires ratedAt inside a rating", () => {
    const doc = new TryOn({ ...validTryOn, rating: { overall: 3 } });
    expect(doc.validateSync()).toBeDefined();
  });

  it("rejects a very long error message", () => {
    expect(new TryOn({ ...validTryOn, error: "x".repeat(2001) }).validateSync()?.errors.error).toBeDefined();
  });
});

describe("document → record mapping", () => {
  const _id = new mongoose.Types.ObjectId("aaaaaaaaaaaaaaaaaaaaaaaa");
  const createdAt = new Date("2026-12-01T00:00:00Z");
  const updatedAt = new Date("2026-12-02T00:00:00Z");

  it("maps an image", () => {
    expect(toImageRecord({ _id, ...validImage, createdAt })).toEqual({
      id: "aaaaaaaaaaaaaaaaaaaaaaaa",
      ...validImage,
      createdAt,
    });
  });

  it("maps a try-on with nulls for missing optional fields", () => {
    const r = toTryOnRecord({ _id, ...validTryOn, status: "pending", createdAt, updatedAt });
    expect(r).toEqual({
      id: "aaaaaaaaaaaaaaaaaaaaaaaa",
      ...validTryOn,
      status: "pending",
      resultImageId: null,
      error: null,
      durationMs: null,
      costUsd: null,
      rating: null,
      createdAt,
      updatedAt,
    });
  });

  it("maps a rating and drops null criteria", () => {
    const ratedAt = new Date();
    const r = toTryOnRecord({
      _id,
      ...validTryOn,
      status: "completed",
      rating: { overall: 4, criteria: { garment: 5, fit: null, identity: undefined }, note: undefined, ratedAt },
      createdAt,
      updatedAt,
    });
    expect(r.rating).toEqual({ overall: 4, criteria: { garment: 5 }, note: "", ratedAt });
  });

  it("maps a rating without criteria", () => {
    const ratedAt = new Date();
    const r = toTryOnRecord({ _id, ...validTryOn, status: "completed", rating: { overall: 2, note: "x", ratedAt }, createdAt, updatedAt });
    expect(r.rating?.criteria).toEqual({});
  });
});

// ---------------------------------------------------------------- outfits

import { outfitSchema, toOutfitRecord } from "@/lib/repo/mongo";

const Outfit = conn.model("OutfitTest", outfitSchema);
const validOutfit = { personImageId: "a".repeat(24), itemImageIds: ["b".repeat(24)] };

describe("outfitSchema", () => {
  it("accepts a minimal outfit with defaults", () => {
    const doc = new Outfit(validOutfit);
    expect(doc.validateSync()).toBeUndefined();
    expect(doc.get("status")).toBe("pending");
    expect(doc.get("stage")).toBe("queued");
    expect(doc.get("advice")).toBeNull();
  });

  it.each([0, 9])("rejects %i items", (n) => {
    const doc = new Outfit({ ...validOutfit, itemImageIds: Array.from({ length: n }, () => "b".repeat(24)) });
    expect(doc.validateSync()?.errors.itemImageIds).toBeDefined();
  });

  it("rejects an unknown stage and status", () => {
    const errors = new Outfit({ ...validOutfit, stage: "advising", status: "done" }).validateSync()?.errors;
    expect(errors?.stage).toBeDefined();
    expect(errors?.status).toBeDefined();
  });

  it("rejects an unknown item type", () => {
    const doc = new Outfit({ ...validOutfit, items: [{ imageId: "b".repeat(24), type: "sock", name: "x", description: "y" }] });
    expect(doc.validateSync()).toBeDefined();
  });

  it("accepts full items and advice", () => {
    const doc = new Outfit({
      ...validOutfit,
      items: [{ imageId: "b".repeat(24), type: "shoes", name: "x", description: "y", color: "qara", isClothing: true }],
      advice: { score: 7, summary: "ok", good: ["a"], improve: [] },
    });
    expect(doc.validateSync()).toBeUndefined();
  });

  it.each([0, 11])("rejects advice score %i", (score) => {
    expect(new Outfit({ ...validOutfit, advice: { score, summary: "x" } }).validateSync()).toBeDefined();
  });

  it("maps a document to a record with defaults", () => {
    const _id = new mongoose.Types.ObjectId("cccccccccccccccccccccccc");
    const createdAt = new Date();
    const r = toOutfitRecord({
      _id,
      ...validOutfit,
      status: "completed",
      stage: "done",
      items: [{ imageId: "b".repeat(24), type: "hat", name: "Papaq", description: "cap" }],
      advice: { score: 6, summary: "s" },
      createdAt,
      updatedAt: createdAt,
    });
    expect(r.id).toBe("cccccccccccccccccccccccc");
    expect(r.items).toEqual([{ imageId: "b".repeat(24), type: "hat", name: "Papaq", description: "cap", color: "", isClothing: true }]);
    expect(r.advice).toEqual({ score: 6, summary: "s", good: [], improve: [] });
    expect([r.prompt, r.resultImageId, r.dressError, r.adviceError, r.error, r.costUsd]).toEqual([null, null, null, null, null, null]);
  });
});

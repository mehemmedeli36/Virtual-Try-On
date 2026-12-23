import mongoose, { Schema, type Connection, type Model } from "mongoose";
import { CATEGORIES, CRITERIA, IMAGE_KINDS, TRYON_STATUSES, type ImageRecord, type Rating, type TryOnRecord, type TryOnStatus } from "../domain";
import { ITEM_TYPES, OUTFIT_STAGES, OUTFIT_STATUSES, type OutfitRecord, type OutfitStatus } from "../outfit/types";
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

const score = { type: Number, min: 1, max: 5 };

const criteriaFields = Object.fromEntries(CRITERIA.map((c) => [c, score]));

export const ratingSchema = new Schema(
  {
    overall: { ...score, required: true },
    criteria: { type: new Schema(criteriaFields, { _id: false }), default: {} },
    note: { type: String, default: "", maxlength: 2000 },
    ratedAt: { type: Date, required: true },
  },
  { _id: false },
);

export const imageSchema = new Schema(
  {
    kind: { type: String, enum: IMAGE_KINDS, required: true },
    storageKey: { type: String, required: true },
    mimeType: { type: String, required: true },
    width: { type: Number, required: true, min: 1 },
    height: { type: Number, required: true, min: 1 },
    sizeBytes: { type: Number, required: true, min: 1 },
    sha256: { type: String, required: true, match: /^[a-f0-9]{64}$/ },
  },
  { timestamps: { createdAt: true, updatedAt: false }, collection: "images" },
);

export const tryonSchema = new Schema(
  {
    batchId: { type: String, required: true, index: true },
    personImageId: { type: String, required: true },
    garmentImageId: { type: String, required: true },
    category: { type: String, enum: CATEGORIES, required: true },
    providerId: { type: String, required: true, index: true },
    status: { type: String, enum: TRYON_STATUSES, required: true, default: "pending", index: true },
    resultImageId: { type: String, default: null },
    error: { type: String, default: null, maxlength: 2000 },
    durationMs: { type: Number, default: null, min: 0 },
    costUsd: { type: Number, default: null, min: 0 },
    rating: { type: ratingSchema, default: null },
  },
  { timestamps: true, collection: "tryons" },
);
tryonSchema.index({ createdAt: -1 });

export const outfitSchema = new Schema(
  {
    personImageId: { type: String, required: true },
    itemImageIds: { type: [String], required: true, validate: (v: string[]) => v.length >= 1 && v.length <= 8 },
    status: { type: String, enum: OUTFIT_STATUSES, required: true, default: "pending", index: true },
    stage: { type: String, enum: OUTFIT_STAGES, required: true, default: "queued" },
    items: {
      type: [
        new Schema(
          {
            imageId: { type: String, required: true },
            type: { type: String, enum: ITEM_TYPES, required: true },
            name: { type: String, required: true },
            description: { type: String, required: true },
            color: { type: String, default: "" },
            isClothing: { type: Boolean, default: true },
          },
          { _id: false },
        ),
      ],
      default: null,
    },
    prompt: { type: String, default: null },
    imageModel: { type: String, default: null },
    resultImageId: { type: String, default: null },
    dressError: { type: String, default: null, maxlength: 2000 },
    advice: {
      type: new Schema(
        {
          score: { type: Number, min: 1, max: 10, required: true },
          summary: { type: String, required: true },
          good: { type: [String], default: [] },
          improve: { type: [String], default: [] },
        },
        { _id: false },
      ),
      default: null,
    },
    adviceError: { type: String, default: null, maxlength: 2000 },
    error: { type: String, default: null, maxlength: 2000 },
    durationMs: { type: Number, default: null, min: 0 },
    costUsd: { type: Number, default: null, min: 0 },
  },
  { timestamps: true, collection: "outfits" },
);
outfitSchema.index({ createdAt: -1 });

type Doc = Record<string, unknown> & { _id: mongoose.Types.ObjectId };

export function toOutfitRecord(doc: Doc): OutfitRecord {
  const items = doc.items as OutfitRecord["items"] | undefined;
  const advice = doc.advice as OutfitRecord["advice"] | undefined;
  return {
    id: doc._id.toString(),
    personImageId: doc.personImageId as string,
    itemImageIds: [...((doc.itemImageIds as string[]) ?? [])],
    status: doc.status as OutfitStatus,
    stage: doc.stage as OutfitRecord["stage"],
    items: items
      ? items.map((i) => ({
          imageId: i.imageId,
          type: i.type,
          name: i.name,
          description: i.description,
          color: i.color ?? "",
          isClothing: i.isClothing ?? true,
        }))
      : null,
    prompt: (doc.prompt as string | null) ?? null,
    imageModel: (doc.imageModel as string | null) ?? null,
    resultImageId: (doc.resultImageId as string | null) ?? null,
    dressError: (doc.dressError as string | null) ?? null,
    advice: advice
      ? { score: advice.score, summary: advice.summary, good: [...(advice.good ?? [])], improve: [...(advice.improve ?? [])] }
      : null,
    adviceError: (doc.adviceError as string | null) ?? null,
    error: (doc.error as string | null) ?? null,
    durationMs: (doc.durationMs as number | null) ?? null,
    costUsd: (doc.costUsd as number | null) ?? null,
    createdAt: doc.createdAt as Date,
    updatedAt: doc.updatedAt as Date,
  };
}

export function toImageRecord(doc: Doc): ImageRecord {
  return {
    id: doc._id.toString(),
    kind: doc.kind as ImageRecord["kind"],
    storageKey: doc.storageKey as string,
    mimeType: doc.mimeType as string,
    width: doc.width as number,
    height: doc.height as number,
    sizeBytes: doc.sizeBytes as number,
    sha256: doc.sha256 as string,
    createdAt: doc.createdAt as Date,
  };
}

export function toTryOnRecord(doc: Doc): TryOnRecord {
  const rating = doc.rating as (Rating & { criteria?: Record<string, number | null> }) | null | undefined;
  return {
    id: doc._id.toString(),
    batchId: doc.batchId as string,
    personImageId: doc.personImageId as string,
    garmentImageId: doc.garmentImageId as string,
    category: doc.category as TryOnRecord["category"],
    providerId: doc.providerId as string,
    status: doc.status as TryOnStatus,
    resultImageId: (doc.resultImageId as string | null) ?? null,
    error: (doc.error as string | null) ?? null,
    durationMs: (doc.durationMs as number | null) ?? null,
    costUsd: (doc.costUsd as number | null) ?? null,
    rating: rating
      ? {
          overall: rating.overall,
          criteria: Object.fromEntries(
            Object.entries(rating.criteria ?? {}).filter(([, v]) => typeof v === "number"),
          ) as Rating["criteria"],
          note: rating.note ?? "",
          ratedAt: rating.ratedAt,
        }
      : null,
    createdAt: doc.createdAt as Date,
    updatedAt: doc.updatedAt as Date,
  };
}

export function createModels(conn: Connection) {
  return {
    Image: (conn.models.Image as Model<unknown>) ?? conn.model("Image", imageSchema),
    TryOn: (conn.models.TryOn as Model<unknown>) ?? conn.model("TryOn", tryonSchema),
    Outfit: (conn.models.Outfit as Model<unknown>) ?? conn.model("Outfit", outfitSchema),
  };
}

export class MongoRepository implements Repository {
  private readonly Image: Model<unknown>;
  private readonly TryOn: Model<unknown>;
  private readonly Outfit: Model<unknown>;

  constructor(conn: Connection) {
    const models = createModels(conn);
    this.Image = models.Image;
    this.TryOn = models.TryOn;
    this.Outfit = models.Outfit;
  }

  static async connect(uri: string): Promise<MongoRepository> {
    const conn = await mongoose.createConnection(uri, { serverSelectionTimeoutMS: 5000 }).asPromise();
    return new MongoRepository(conn);
  }

  async createImage(data: NewImage): Promise<ImageRecord> {
    const doc = await this.Image.create(data);
    return toImageRecord((doc as unknown as { toObject(): Doc }).toObject());
  }

  async getImage(id: string): Promise<ImageRecord | null> {
    if (!isValidId(id)) return null;
    const doc = (await this.Image.findById(id).lean()) as Doc | null;
    return doc ? toImageRecord(doc) : null;
  }

  async createTryOns(items: NewTryOn[]): Promise<TryOnRecord[]> {
    if (items.length === 0) return [];
    const docs = await this.TryOn.insertMany(items.map((i) => ({ ...i, status: "pending" })));
    return docs.map((d) => toTryOnRecord((d as unknown as { toObject(): Doc }).toObject()));
  }

  async getTryOn(id: string): Promise<TryOnRecord | null> {
    if (!isValidId(id)) return null;
    const doc = (await this.TryOn.findById(id).lean()) as Doc | null;
    return doc ? toTryOnRecord(doc) : null;
  }

  async getTryOns(ids: string[]): Promise<TryOnRecord[]> {
    const valid = ids.filter(isValidId);
    if (valid.length === 0) return [];
    const docs = (await this.TryOn.find({ _id: { $in: valid } }).lean()) as Doc[];
    const byId = new Map(docs.map((d) => [d._id.toString(), toTryOnRecord(d)]));
    return valid.map((id) => byId.get(id)).filter((r): r is TryOnRecord => Boolean(r));
  }

  async listTryOns(filter: TryOnFilter = {}): Promise<TryOnRecord[]> {
    const q: Record<string, unknown> = {};
    if (filter.providerId) q.providerId = filter.providerId;
    if (filter.batchId) q.batchId = filter.batchId;
    if (filter.status) q.status = filter.status;
    if (filter.rated !== undefined) q.rating = filter.rated ? { $ne: null } : null;
    let query = this.TryOn.find(q).sort({ createdAt: -1, _id: -1 });
    if (filter.limit !== undefined) query = query.limit(filter.limit);
    const docs = (await query.lean()) as Doc[];
    return docs.map(toTryOnRecord);
  }

  async updateTryOn(id: string, patch: TryOnPatch, expectedStatus?: TryOnStatus): Promise<TryOnRecord | null> {
    if (!isValidId(id)) return null;
    const filter: Record<string, unknown> = { _id: id };
    if (expectedStatus) filter.status = expectedStatus;
    const doc = (await this.TryOn.findOneAndUpdate(filter, { $set: patch }, { new: true, runValidators: true }).lean()) as Doc | null;
    return doc ? toTryOnRecord(doc) : null;
  }

  async setRating(id: string, rating: Rating): Promise<TryOnRecord | null> {
    return this.updateTryOn(id, { rating });
  }

  async createOutfit(data: NewOutfit): Promise<OutfitRecord> {
    const doc = await this.Outfit.create({ ...data, status: "pending", stage: "queued" });
    return toOutfitRecord((doc as unknown as { toObject(): Doc }).toObject());
  }

  async getOutfit(id: string): Promise<OutfitRecord | null> {
    if (!isValidId(id)) return null;
    const doc = (await this.Outfit.findById(id).lean()) as Doc | null;
    return doc ? toOutfitRecord(doc) : null;
  }

  async listOutfits(limit = 100, status?: OutfitStatus): Promise<OutfitRecord[]> {
    const docs = (await this.Outfit.find(status ? { status } : {})
      .sort({ createdAt: -1, _id: -1 })
      .limit(limit)
      .lean()) as Doc[];
    return docs.map(toOutfitRecord);
  }

  async updateOutfit(id: string, patch: OutfitPatch, expectedStatus?: OutfitStatus): Promise<OutfitRecord | null> {
    if (!isValidId(id)) return null;
    const filter: Record<string, unknown> = { _id: id };
    if (expectedStatus) filter.status = expectedStatus;
    const doc = (await this.Outfit.findOneAndUpdate(filter, { $set: patch }, { new: true, runValidators: true }).lean()) as Doc | null;
    return doc ? toOutfitRecord(doc) : null;
  }
}

import { AppError, badRequest, errorMessage, notFound } from "../errors";
import { processResult } from "../images/process";
import type { InputImage } from "../providers/types";
import type { Repository } from "../repo/types";
import type { Storage } from "../storage/storage";
import type { Scheduler } from "../services/tryon-service";
import { GeminiDresser, type Dresser } from "./dressers";
import type { GeminiGateway } from "./gemini";
import {
  ADVICE_INSTRUCTIONS,
  ADVICE_JSON_SCHEMA,
  ANALYSIS_INSTRUCTIONS,
  ANALYSIS_JSON_SCHEMA,
  adviceInput,
  parseAdvice,
  parseAnalysis,
  sortByLayer,
} from "./prompts";
import { MAX_OUTFIT_ITEMS, type ItemAnalysis, type OutfitRecord } from "./types";

export interface OutfitServiceDeps {
  repo: Repository;
  storage: Storage;
  /** null when GEMINI_API_KEY is missing: outfit mode is then disabled. */
  gateway: GeminiGateway | null;
  textModel: string;
  imageModel: string;
  /**
   * Who dresses the person, tried in order until one succeeds.
   * Default: only the Gemini image model.
   */
  dressers?: Dresser[];
  timeoutMs: number;
  schedule?: Scheduler;
  now?: () => number;
}

export interface CreateOutfitBody {
  personImageId: string;
  itemImageIds: string[];
}

const MAX_ERROR = 1000;

export class OutfitService {
  private readonly repo: Repository;
  private readonly storage: Storage;
  private readonly gateway: GeminiGateway | null;
  readonly textModel: string;
  readonly imageModel: string;
  readonly dressers: Dresser[];
  private readonly timeoutMs: number;
  private readonly schedule: Scheduler;
  private readonly now: () => number;

  constructor(deps: OutfitServiceDeps) {
    this.repo = deps.repo;
    this.storage = deps.storage;
    this.gateway = deps.gateway;
    this.textModel = deps.textModel;
    this.imageModel = deps.imageModel;
    this.dressers = deps.dressers ?? (deps.gateway ? [new GeminiDresser(deps.gateway, deps.imageModel)] : []);
    this.timeoutMs = deps.timeoutMs;
    this.schedule =
      deps.schedule ??
      ((task) => {
        void task().catch((err) => console.error("[outfit] background task crashed:", err));
      });
    this.now = deps.now ?? Date.now;
  }

  get enabled(): boolean {
    return this.gateway !== null;
  }

  info() {
    return {
      enabled: this.enabled,
      textModel: this.textModel,
      imageModel: this.imageModel,
      maxItems: MAX_OUTFIT_ITEMS,
      estimatedCostUsd: this.dressers[0]?.costUsd ?? null,
      dressers: this.dressers.map((d) => ({ id: d.id, label: d.label, costUsd: d.costUsd, free: d.free })),
    };
  }

  private async readImage(id: string): Promise<{ kind: string; image: InputImage }> {
    const record = await this.repo.getImage(id);
    if (!record) throw notFound("Şəkil tapılmadı.");
    const buffer = await this.storage.read(record.storageKey).catch(() => {
      throw notFound("Şəkil faylı tapılmadı.");
    });
    return { kind: record.kind, image: { buffer, mimeType: record.mimeType } };
  }

  async create(body: CreateOutfitBody): Promise<OutfitRecord> {
    if (!this.gateway) {
      throw new AppError(503, "Kombin rejimi söndürülüb: .env faylında GEMINI_API_KEY yoxdur.", "outfit_disabled");
    }
    if (body.itemImageIds.length < 1 || body.itemImageIds.length > MAX_OUTFIT_ITEMS) {
      throw badRequest(`1-dən ${MAX_OUTFIT_ITEMS}-ə qədər əşya şəkli göndərin.`, "item_count");
    }
    if (new Set(body.itemImageIds).size !== body.itemImageIds.length) {
      throw badRequest("Eyni əşya şəkli iki dəfə seçilib.", "duplicate_item");
    }
    if (body.itemImageIds.includes(body.personImageId)) {
      throw badRequest("Şəxsin şəkli əşya kimi də seçilib.", "wrong_image_kind");
    }

    const person = await this.repo.getImage(body.personImageId);
    if (!person) throw notFound("Şəxsin şəkli tapılmadı.");
    if (person.kind !== "person") throw badRequest("personImageId şəxs şəkli olmalıdır.", "wrong_image_kind");
    for (const id of body.itemImageIds) {
      const img = await this.repo.getImage(id);
      if (!img) throw notFound("Əşya şəkillərindən biri tapılmadı.");
      if (img.kind !== "garment") throw badRequest("Əşya şəkilləri 'garment' tipində yüklənməlidir.", "wrong_image_kind");
    }

    const outfit = await this.repo.createOutfit(body);
    this.schedule(() => this.run(outfit.id).then(() => undefined));
    return outfit;
  }

  /** Runs the whole pipeline. Never throws; the outcome is written to the record. */
  async run(id: string): Promise<OutfitRecord | null> {
    const claimed = await this.repo.updateOutfit(id, { status: "processing", stage: "analyzing" }, "pending");
    if (!claimed) return this.repo.getOutfit(id);
    const gateway = this.gateway;
    const started = this.now();
    const signal = AbortSignal.timeout(this.timeoutMs);

    try {
      if (!gateway) throw new Error("GEMINI_API_KEY yoxdur.");

      const person = await this.readImage(claimed.personImageId);
      const itemImages = await Promise.all(claimed.itemImageIds.map((i) => this.readImage(i)));

      // Step 2: recognize items.
      const raw = await gateway.generateJson({
        model: this.textModel,
        instructions: ANALYSIS_INSTRUCTIONS,
        text: `There are ${itemImages.length} images, in order.`,
        images: itemImages.map((i) => i.image),
        schema: ANALYSIS_JSON_SCHEMA,
        signal,
      });
      const items = parseAnalysis(raw, claimed.itemImageIds);
      await this.repo.updateOutfit(id, { items, stage: "dressing" });

      // Steps 3 and 4 do not depend on each other: run them side by side.
      const imageById = new Map(claimed.itemImageIds.map((imgId, i) => [imgId, itemImages[i].image]));
      const [dress] = await Promise.all([
        this.dress(id, person.image, items, imageById, signal),
        this.advise(id, gateway, items, signal),
      ]);

      return await this.repo.updateOutfit(id, {
        status: "completed",
        stage: "done",
        durationMs: Math.max(0, this.now() - started),
        costUsd: dress.costUsd,
      });
    } catch (err) {
      const timedOut = signal.aborted;
      const message = timedOut
        ? `Vaxt bitdi (${Math.round(this.timeoutMs / 1000)} san.)`
        : errorMessage(err).slice(0, MAX_ERROR);
      return this.repo.updateOutfit(id, {
        status: "failed",
        stage: "done",
        error: message,
        durationMs: Math.max(0, this.now() - started),
      });
    }
  }

  /**
   * Step 3. Tries each dresser in order (e.g. paid Gemini, then free Qwen).
   * Failures are stored in dressError instead of failing the whole outfit.
   */
  private async dress(
    id: string,
    person: InputImage,
    items: ItemAnalysis[],
    imageById: Map<string, InputImage>,
    signal: AbortSignal,
  ): Promise<{ costUsd: number | null }> {
    const clothing = sortByLayer(items.filter((i) => i.isClothing));
    if (clothing.length === 0) {
      await this.repo.updateOutfit(id, { dressError: "Geyindirmək üçün heç bir geyim tanınmadı." });
      return { costUsd: null };
    }
    if (this.dressers.length === 0) {
      await this.repo.updateOutfit(id, { dressError: "Geyindirmə modeli qoşulmayıb." });
      return { costUsd: null };
    }

    const errors: string[] = [];
    for (const dresser of this.dressers) {
      try {
        const out = await dresser.dress({ person, clothing, imageById, signal });
        const processed = await processResult(out.image);
        const storageKey = await this.storage.save(processed.buffer, "jpg");
        const result = await this.repo.createImage({
          kind: "result",
          storageKey,
          mimeType: processed.mimeType,
          width: processed.width,
          height: processed.height,
          sizeBytes: processed.sizeBytes,
          sha256: processed.sha256,
        });
        await this.repo.updateOutfit(id, {
          resultImageId: result.id,
          prompt: out.prompt,
          imageModel: dresser.label,
          // Earlier failures are kept so you can see why the fallback was used.
          dressError: errors.length ? `Əvvəlki cəhd alınmadı — ${errors.join(" | ")}`.slice(0, MAX_ERROR) : null,
        });
        return { costUsd: dresser.costUsd };
      } catch (err) {
        if (signal.aborted) throw err;
        errors.push(this.dressers.length > 1 ? `${dresser.label}: ${errorMessage(err)}` : errorMessage(err));
      }
    }
    await this.repo.updateOutfit(id, { dressError: errors.join(" | ").slice(0, MAX_ERROR) });
    return { costUsd: null };
  }

  /** Step 4. Failures are stored in adviceError. */
  private async advise(id: string, gateway: GeminiGateway, items: ItemAnalysis[], signal: AbortSignal): Promise<void> {
    try {
      if (!items.some((i) => i.isClothing)) throw new Error("Məsləhət üçün heç bir geyim tanınmadı.");
      const raw = await gateway.generateJson({
        model: this.textModel,
        instructions: ADVICE_INSTRUCTIONS,
        text: adviceInput(items),
        schema: ADVICE_JSON_SCHEMA,
        signal,
      });
      await this.repo.updateOutfit(id, { advice: parseAdvice(raw), adviceError: null });
    } catch (err) {
      if (signal.aborted) throw err;
      await this.repo.updateOutfit(id, { adviceError: errorMessage(err).slice(0, MAX_ERROR) });
    }
  }

  async get(id: string): Promise<OutfitRecord> {
    const o = await this.repo.getOutfit(id);
    if (!o) throw notFound("Kombin tapılmadı.");
    return o;
  }

  async list(limit = 50): Promise<OutfitRecord[]> {
    return this.repo.listOutfits(limit);
  }

  async failStaleRuns(): Promise<number> {
    const cutoff = this.now() - this.timeoutMs * 2;
    let count = 0;
    for (const status of ["pending", "processing"] as const) {
      for (const o of await this.repo.listOutfits(1000, status)) {
        if (o.updatedAt.getTime() < cutoff) {
          const done = await this.repo.updateOutfit(
            o.id,
            { status: "failed", stage: "done", error: "Yarımçıq qalıb (server yenidən başladılıb)" },
            status,
          );
          if (done) count++;
        }
      }
    }
    return count;
  }
}

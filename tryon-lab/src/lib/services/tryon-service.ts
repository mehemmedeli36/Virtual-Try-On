import { randomUUID } from "node:crypto";
import type { ImageKind, ImageRecord, TryOnRecord } from "../domain";
import { isFinalStatus } from "../domain";
import { badRequest, conflict, errorMessage, notFound } from "../errors";
import { processResult, processUpload } from "../images/process";
import type { ProviderRegistry } from "../providers/registry";
import type { Repository, TryOnFilter } from "../repo/types";
import type { Storage } from "../storage/storage";
import type { CreateTryOnBody, RatingBody } from "../validation";
import { computeOverall, computeStats, type OverallStats, type ProviderStats } from "./stats";

export type Scheduler = (task: () => Promise<void>) => void;

export interface TryOnServiceDeps {
  repo: Repository;
  storage: Storage;
  registry: ProviderRegistry;
  timeoutMs: number;
  /** How background work is started. Default: fire and forget. Tests pass a collector. */
  schedule?: Scheduler;
  now?: () => number;
}

export interface CreateRunResult {
  batchId: string;
  tryons: TryOnRecord[];
}

const MAX_ERROR_CHARS = 1000;

export class TryOnService {
  private readonly repo: Repository;
  private readonly storage: Storage;
  private readonly registry: ProviderRegistry;
  private readonly timeoutMs: number;
  private readonly schedule: Scheduler;
  private readonly now: () => number;

  constructor(deps: TryOnServiceDeps) {
    this.repo = deps.repo;
    this.storage = deps.storage;
    this.registry = deps.registry;
    this.timeoutMs = deps.timeoutMs;
    this.schedule =
      deps.schedule ??
      ((task) => {
        void task().catch((err) => console.error("[tryon] background task crashed:", err));
      });
    this.now = deps.now ?? Date.now;
  }

  // ---------- images ----------

  async uploadImage(buffer: Buffer, kind: Exclude<ImageKind, "result">): Promise<ImageRecord> {
    const processed = await processUpload(buffer);
    const storageKey = await this.storage.save(processed.buffer, "jpg");
    return this.repo.createImage({
      kind,
      storageKey,
      mimeType: processed.mimeType,
      width: processed.width,
      height: processed.height,
      sizeBytes: processed.sizeBytes,
      sha256: processed.sha256,
    });
  }

  async readImage(id: string): Promise<{ record: ImageRecord; buffer: Buffer }> {
    const record = await this.repo.getImage(id);
    if (!record) throw notFound("Şəkil tapılmadı.");
    try {
      return { record, buffer: await this.storage.read(record.storageKey) };
    } catch {
      throw notFound("Şəkil faylı tapılmadı.");
    }
  }

  // ---------- try-on runs ----------

  async createRun(body: CreateTryOnBody): Promise<CreateRunResult> {
    const [person, garment] = await Promise.all([
      this.repo.getImage(body.personImageId),
      this.repo.getImage(body.garmentImageId),
    ]);
    if (!person) throw notFound("Şəxsin şəkli tapılmadı.");
    if (!garment) throw notFound("Geyimin şəkli tapılmadı.");
    if (person.kind !== "person") throw badRequest("personImageId şəxs şəkli olmalıdır.", "wrong_image_kind");
    if (garment.kind !== "garment") throw badRequest("garmentImageId geyim şəkli olmalıdır.", "wrong_image_kind");

    for (const providerId of body.providerIds) {
      const provider = this.registry.get(providerId);
      if (!provider) throw badRequest(`Naməlum AI: ${providerId}`, "unknown_provider");
      if (!provider.supportedCategories.includes(body.category)) {
        throw badRequest(`${provider.label} bu kateqoriyanı dəstəkləmir: ${body.category}`, "unsupported_category");
      }
    }

    const batchId = randomUUID();
    const tryons = await this.repo.createTryOns(
      body.providerIds.map((providerId) => ({
        batchId,
        personImageId: person.id,
        garmentImageId: garment.id,
        category: body.category,
        providerId,
      })),
    );

    const ids = tryons.map((t) => t.id);
    this.schedule(() => this.runMany(ids));
    return { batchId, tryons };
  }

  async runMany(ids: string[]): Promise<void> {
    await Promise.all(ids.map((id) => this.runTryOn(id)));
  }

  /**
   * Runs one try-on. Never throws: any failure is written to the record.
   * Only a "pending" record is picked up, so running the same id twice is harmless.
   */
  async runTryOn(id: string): Promise<TryOnRecord | null> {
    const claimed = await this.repo.updateTryOn(id, { status: "processing" }, "pending");
    if (!claimed) return this.repo.getTryOn(id);

    const started = this.now();
    try {
      const provider = this.registry.get(claimed.providerId);
      if (!provider) throw new Error(`Provider is not available: ${claimed.providerId}`);

      const [person, garment] = await Promise.all([
        this.readImage(claimed.personImageId),
        this.readImage(claimed.garmentImageId),
      ]);

      const signal = AbortSignal.timeout(this.timeoutMs);
      const output = await provider.run({
        person: { buffer: person.buffer, mimeType: person.record.mimeType },
        garment: { buffer: garment.buffer, mimeType: garment.record.mimeType },
        category: claimed.category,
        signal,
      });

      const processed = await processResult(output.image);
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

      return await this.repo.updateTryOn(
        id,
        {
          status: "completed",
          resultImageId: result.id,
          durationMs: Math.max(0, this.now() - started),
          costUsd: output.costUsd ?? provider.estimatedCostUsd,
          error: null,
        },
        "processing",
      );
    } catch (err) {
      const isTimeout = err instanceof DOMException && (err.name === "TimeoutError" || err.name === "AbortError");
      const message = isTimeout
        ? `Vaxt bitdi (${Math.round(this.timeoutMs / 1000)} san.)`
        : errorMessage(err).slice(0, MAX_ERROR_CHARS);
      return this.repo.updateTryOn(
        id,
        { status: "failed", error: message, durationMs: Math.max(0, this.now() - started) },
        "processing",
      );
    }
  }

  /**
   * Marks runs that were left unfinished (e.g. the server restarted mid-run) as failed,
   * so they do not spin forever in the UI.
   */
  async failStaleRuns(): Promise<number> {
    const cutoff = this.now() - this.timeoutMs * 2;
    let count = 0;
    for (const status of ["pending", "processing"] as const) {
      const list = await this.repo.listTryOns({ status });
      for (const t of list) {
        if (t.updatedAt.getTime() < cutoff) {
          const updated = await this.repo.updateTryOn(t.id, { status: "failed", error: "Yarımçıq qalıb (server yenidən başladılıb)" }, status);
          if (updated) count++;
        }
      }
    }
    return count;
  }

  // ---------- reading & rating ----------

  async getTryOn(id: string): Promise<TryOnRecord> {
    const t = await this.repo.getTryOn(id);
    if (!t) throw notFound("Sınaq tapılmadı.");
    return t;
  }

  async getTryOns(ids: string[]): Promise<TryOnRecord[]> {
    return this.repo.getTryOns(ids);
  }

  async listTryOns(filter: TryOnFilter): Promise<TryOnRecord[]> {
    return this.repo.listTryOns(filter);
  }

  async rate(id: string, body: RatingBody): Promise<TryOnRecord> {
    const t = await this.getTryOn(id);
    if (t.status !== "completed") {
      throw conflict(
        isFinalStatus(t.status) ? "Uğursuz nəticəni qiymətləndirmək olmaz." : "Nəticə hələ hazır deyil.",
      );
    }
    const updated = await this.repo.setRating(id, {
      overall: body.overall,
      criteria: body.criteria ?? {},
      note: body.note ?? "",
      ratedAt: new Date(this.now()),
    });
    if (!updated) throw notFound("Sınaq tapılmadı.");
    return updated;
  }

  async stats(): Promise<{ overall: OverallStats; providers: ProviderStats[] }> {
    const all = await this.repo.listTryOns();
    const ids = [...new Set([...this.registry.list().map((p) => p.id), ...all.map((r) => r.providerId)])];
    const providers = computeStats(all, ids).filter((s) => s.total > 0 || this.registry.has(s.providerId));
    return { overall: computeOverall(all), providers };
  }
}

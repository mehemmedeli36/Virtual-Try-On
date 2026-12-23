import { AppError, badRequest, errorMessage } from "@/lib/errors";
import type { TryOnRecord } from "@/lib/domain";
import { MAX_UPLOAD_BYTES } from "@/lib/images/process";
import { toProviderInfo } from "@/lib/providers/types";
import type { ProviderRegistry } from "@/lib/providers/registry";
import type { TryOnService } from "@/lib/services/tryon-service";
import type { OutfitService } from "@/lib/outfit/outfit-service";
import { ITEM_TYPE_LABELS, STAGE_LABELS, type OutfitRecord } from "@/lib/outfit/types";
import {
  createOutfitSchema,
  createTryOnSchema,
  formatZodError,
  idSchema,
  listQuerySchema,
  ratingSchema,
  uploadKindSchema,
} from "@/lib/validation";

export interface HandlerDeps {
  service: TryOnService;
  registry: ProviderRegistry;
  outfits?: OutfitService;
}

export const imageUrl = (id: string) => `/api/images/${id}`;

export function toTryOnDto(t: TryOnRecord, registry?: ProviderRegistry) {
  return {
    id: t.id,
    batchId: t.batchId,
    providerId: t.providerId,
    providerLabel: registry?.get(t.providerId)?.label ?? t.providerId,
    category: t.category,
    status: t.status,
    error: t.error,
    durationMs: t.durationMs,
    costUsd: t.costUsd,
    rating: t.rating ? { ...t.rating, ratedAt: t.rating.ratedAt.toISOString() } : null,
    personImageUrl: imageUrl(t.personImageId),
    garmentImageUrl: imageUrl(t.garmentImageId),
    resultImageUrl: t.resultImageId ? imageUrl(t.resultImageId) : null,
    createdAt: t.createdAt.toISOString(),
    updatedAt: t.updatedAt.toISOString(),
  };
}
export type TryOnDto = ReturnType<typeof toTryOnDto>;

export function toOutfitDto(o: OutfitRecord) {
  return {
    id: o.id,
    status: o.status,
    stage: o.stage,
    stageLabel: o.status === "failed" ? "Xəta" : STAGE_LABELS[o.stage],
    personImageUrl: imageUrl(o.personImageId),
    items: o.itemImageIds.map((imageId) => {
      const a = o.items?.find((i) => i.imageId === imageId) ?? null;
      return {
        imageId,
        imageUrl: imageUrl(imageId),
        type: a?.type ?? null,
        typeLabel: a ? ITEM_TYPE_LABELS[a.type] : null,
        name: a?.name ?? null,
        color: a?.color ?? null,
        description: a?.description ?? null,
        isClothing: a?.isClothing ?? null,
      };
    }),
    resultImageUrl: o.resultImageId ? imageUrl(o.resultImageId) : null,
    advice: o.advice,
    prompt: o.prompt,
    imageModel: o.imageModel,
    dressError: o.dressError,
    adviceError: o.adviceError,
    error: o.error,
    durationMs: o.durationMs,
    costUsd: o.costUsd,
    createdAt: o.createdAt.toISOString(),
    updatedAt: o.updatedAt.toISOString(),
  };
}
export type OutfitDto = ReturnType<typeof toOutfitDto>;

export function json(data: unknown, status = 200): Response {
  return Response.json(data, { status });
}

/** Converts any thrown error into a JSON error response. Unknown errors become 500. */
export function errorResponse(err: unknown): Response {
  if (err instanceof AppError) return json({ error: err.message, code: err.code }, err.status);
  console.error("[api] unexpected error:", err);
  return json({ error: "Gözlənilməz server xətası.", detail: errorMessage(err).slice(0, 300), code: "internal" }, 500);
}

async function handle(fn: () => Promise<Response>): Promise<Response> {
  try {
    return await fn();
  } catch (err) {
    return errorResponse(err);
  }
}

function parseId(raw: string): string {
  const parsed = idSchema.safeParse(raw);
  if (!parsed.success) throw badRequest("Yanlış ID formatı.", "invalid_id");
  return parsed.data;
}

async function readJson(req: Request): Promise<unknown> {
  try {
    return await req.json();
  } catch {
    throw badRequest("Sorğunun gövdəsi düzgün JSON deyil.", "invalid_json");
  }
}

export function createHandlers({ service, registry, outfits }: HandlerDeps) {
  const requireOutfits = (): OutfitService => {
    if (!outfits) throw new AppError(503, "Kombin rejimi qoşulmayıb.", "outfit_disabled");
    return outfits;
  };

  return {
    /** GET /api/outfits/info */
    outfitInfo: () =>
      handle(async () =>
        json(outfits ? outfits.info() : { enabled: false, textModel: null, imageModel: null, maxItems: 0, estimatedCostUsd: null }),
      ),

    /** POST /api/outfits */
    createOutfit: (req: Request) =>
      handle(async () => {
        const svc = requireOutfits();
        const parsed = createOutfitSchema.safeParse(await readJson(req));
        if (!parsed.success) throw badRequest(formatZodError(parsed.error), "validation");
        return json({ outfit: toOutfitDto(await svc.create(parsed.data)) }, 202);
      }),

    /** GET /api/outfits?limit= */
    listOutfits: (req: Request) =>
      handle(async () => {
        const svc = requireOutfits();
        const raw = new URL(req.url).searchParams.get("limit");
        const limit = raw === null ? 50 : Number(raw);
        if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw badRequest("limit 1–500 arası olmalıdır.", "validation");
        return json({ outfits: (await svc.list(limit)).map(toOutfitDto) });
      }),

    /** GET /api/outfits/:id */
    getOutfit: (_req: Request, id: string) =>
      handle(async () => json({ outfit: toOutfitDto(await requireOutfits().get(parseId(id))) })),

    /** GET /api/providers */
    listProviders: () =>
      handle(async () => json({ providers: registry.list().map(toProviderInfo) })),

    /** POST /api/images  (multipart: file, kind=person|garment) */
    uploadImage: (req: Request) =>
      handle(async () => {
        const contentLength = Number(req.headers.get("content-length") ?? "0");
        if (contentLength > MAX_UPLOAD_BYTES + 64 * 1024) {
          throw new AppError(413, `Şəkil çox böyükdür (maksimum ${MAX_UPLOAD_BYTES / 1024 / 1024} MB).`, "payload_too_large");
        }
        let form: FormData;
        try {
          form = await req.formData();
        } catch {
          throw badRequest("Sorğu multipart/form-data olmalıdır.", "invalid_form");
        }
        const kind = uploadKindSchema.safeParse(form.get("kind"));
        if (!kind.success) throw badRequest("kind 'person' və ya 'garment' olmalıdır.", "invalid_kind");
        const file = form.get("file");
        if (!file || typeof file === "string") throw badRequest("Fayl göndərilməyib (file sahəsi).", "missing_file");
        const buffer = Buffer.from(await (file as Blob).arrayBuffer());
        const record = await service.uploadImage(buffer, kind.data);
        return json(
          {
            id: record.id,
            kind: record.kind,
            url: imageUrl(record.id),
            width: record.width,
            height: record.height,
            sizeBytes: record.sizeBytes,
          },
          201,
        );
      }),

    /** GET /api/images/:id */
    getImage: (_req: Request, id: string) =>
      handle(async () => {
        const { record, buffer } = await service.readImage(parseId(id));
        return new Response(new Uint8Array(buffer), {
          status: 200,
          headers: {
            "Content-Type": record.mimeType,
            "Content-Length": String(buffer.length),
            // Images never change once stored.
            "Cache-Control": "private, max-age=31536000, immutable",
          },
        });
      }),

    /** POST /api/tryons */
    createTryOns: (req: Request) =>
      handle(async () => {
        const parsed = createTryOnSchema.safeParse(await readJson(req));
        if (!parsed.success) throw badRequest(formatZodError(parsed.error), "validation");
        const run = await service.createRun(parsed.data);
        return json({ batchId: run.batchId, tryons: run.tryons.map((t) => toTryOnDto(t, registry)) }, 202);
      }),

    /** GET /api/tryons?ids=a,b&providerId=&status=&rated=&limit= */
    listTryOns: (req: Request) =>
      handle(async () => {
        const params = Object.fromEntries(new URL(req.url).searchParams.entries());
        const parsed = listQuerySchema.safeParse(params);
        if (!parsed.success) throw badRequest(formatZodError(parsed.error), "validation");
        const q = parsed.data;
        const list = q.ids
          ? await service.getTryOns(q.ids)
          : await service.listTryOns({
              providerId: q.providerId,
              batchId: q.batchId,
              status: q.status,
              rated: q.rated,
              limit: q.limit,
            });
        return json({ tryons: list.map((t) => toTryOnDto(t, registry)) });
      }),

    /** GET /api/tryons/:id */
    getTryOn: (_req: Request, id: string) =>
      handle(async () => json({ tryon: toTryOnDto(await service.getTryOn(parseId(id)), registry) })),

    /** PUT /api/tryons/:id/rating */
    rateTryOn: (req: Request, id: string) =>
      handle(async () => {
        const tryonId = parseId(id);
        const parsed = ratingSchema.safeParse(await readJson(req));
        if (!parsed.success) throw badRequest(formatZodError(parsed.error), "validation");
        const updated = await service.rate(tryonId, parsed.data);
        return json({ tryon: toTryOnDto(updated, registry) });
      }),

    /** GET /api/stats */
    stats: () =>
      handle(async () => {
        const stats = await service.stats();
        const labels = Object.fromEntries(registry.list().map((p) => [p.id, p.label]));
        return json({
          overall: stats.overall,
          providers: stats.providers.map((s) => ({ ...s, providerLabel: labels[s.providerId] ?? s.providerId })),
        });
      }),
  };
}

export type Handlers = ReturnType<typeof createHandlers>;

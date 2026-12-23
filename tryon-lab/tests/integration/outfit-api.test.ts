import { describe, expect, it } from "vitest";
import { createHandlers, toOutfitDto } from "@/server/handlers";
import { createTestApp, jsonRequest, makeImage, multipartRequest, type TestApp } from "../helpers";

const BASE = "http://localhost";

async function body<T = Record<string, unknown>>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

async function upload(app: TestApp, kind: "person" | "garment") {
  const file = new File([new Uint8Array(await makeImage())], "x.jpg", { type: "image/jpeg" });
  const res = await app.handlers.uploadImage(multipartRequest({ kind, file }));
  return (await body<{ id: string }>(res)).id;
}

async function start(app: TestApp, items = 2) {
  const personImageId = await upload(app, "person");
  const itemImageIds: string[] = [];
  for (let i = 0; i < items; i++) itemImageIds.push(await upload(app, "garment"));
  const res = await app.handlers.createOutfit(jsonRequest(`${BASE}/api/outfits`, { personImageId, itemImageIds }));
  return { res, data: await body<{ outfit: Record<string, unknown> & { id: string } }>(res), personImageId, itemImageIds };
}

describe("GET /api/outfits/info", () => {
  it("reports enabled mode and models", async () => {
    const data = await body(await createTestApp().handlers.outfitInfo());
    expect(data).toEqual({
      enabled: true,
      textModel: "test-text",
      imageModel: "gemini-3.1-flash-image",
      maxItems: 8,
      estimatedCostUsd: 0.067,
      dressers: [{ id: "gemini:gemini-3.1-flash-image", label: "gemini-3.1-flash-image", costUsd: 0.067, free: false }],
    });
  });

  it("reports disabled without a key", async () => {
    expect((await body(await createTestApp({ gemini: null }).handlers.outfitInfo())).enabled).toBe(false);
  });

  it("reports disabled when outfit mode is not wired at all", async () => {
    const app = createTestApp();
    const h = createHandlers({ service: app.service, registry: app.registry });
    expect(await body(await h.outfitInfo())).toMatchObject({ enabled: false, maxItems: 0 });
  });
});

describe("POST /api/outfits", () => {
  it("returns 202 with a queued outfit and item URLs", async () => {
    const app = createTestApp();
    const { res, data, personImageId, itemImageIds } = await start(app, 3);
    expect(res.status).toBe(202);
    const o = data.outfit as unknown as Record<string, unknown> & { items: Array<Record<string, unknown>> };
    expect(o.status).toBe("pending");
    expect(o.stage).toBe("queued");
    expect(o.stageLabel).toBe("Növbədə");
    expect(o.personImageUrl).toBe(`/api/images/${personImageId}`);
    expect(o.items.map((i) => i.imageUrl)).toEqual(itemImageIds.map((id) => `/api/images/${id}`));
    expect(o.items.every((i) => i.name === null && i.type === null)).toBe(true);
    await app.flush();
  });

  it("completes in the background with recognized items, image and advice", async () => {
    const app = createTestApp();
    const { data } = await start(app, 2);
    await app.flush();
    const o = (await body<{ outfit: Record<string, unknown> & { items: Array<Record<string, unknown>> } }>(
      await app.handlers.getOutfit(new Request(BASE), data.outfit.id),
    )).outfit;
    expect(o.status).toBe("completed");
    expect(o.stageLabel).toBe("Hazırdır");
    expect(o.items.map((i) => [i.type, i.typeLabel, i.name, i.color])).toEqual([
      ["top", "Kofta / köynək", "Əşya 1", "qara"],
      ["bottom", "Şalvar / ətək", "Əşya 2", "qara"],
    ]);
    expect(String(o.resultImageUrl)).toMatch(/^\/api\/images\/[a-f0-9]{24}$/);
    expect((o.advice as { score: number }).score).toBe(8);
    expect(o.costUsd).toBe(0.067);
  });

  it("the result image can be downloaded", async () => {
    const app = createTestApp();
    const { data } = await start(app, 1);
    await app.flush();
    const o = (await body<{ outfit: { resultImageUrl: string } }>(await app.handlers.getOutfit(new Request(BASE), data.outfit.id))).outfit;
    const res = await app.handlers.getImage(new Request(BASE), o.resultImageUrl.split("/").pop()!);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/jpeg");
  });

  it("503 when Gemini is not configured", async () => {
    const app = createTestApp({ gemini: null });
    const { res, data } = await start(app, 1);
    expect(res.status).toBe(503);
    expect((data as unknown as { code: string }).code).toBe("outfit_disabled");
  });

  it("503 when outfit mode is not wired", async () => {
    const app = createTestApp();
    const h = createHandlers({ service: app.service, registry: app.registry });
    const res = await h.createOutfit(jsonRequest(BASE, { personImageId: "a".repeat(24), itemImageIds: ["b".repeat(24)] }));
    expect(res.status).toBe(503);
  });

  it.each([
    [{}, /personImageId/],
    [{ personImageId: "a".repeat(24), itemImageIds: [] }, /Ən azı bir əşya/],
    [{ personImageId: "a".repeat(24), itemImageIds: Array.from({ length: 9 }, () => "b".repeat(24)) }, /Ən çox 8/],
    [{ personImageId: "x", itemImageIds: ["b".repeat(24)] }, /personImageId/],
    [{ personImageId: "a".repeat(24), itemImageIds: ["nope"] }, /itemImageIds/],
  ])("400 for %j", async (payload, message) => {
    const res = await createTestApp().handlers.createOutfit(jsonRequest(BASE, payload));
    expect(res.status).toBe(400);
    const data = await body(res);
    expect(data.code).toBe("validation");
    expect(String(data.error)).toMatch(message);
  });

  it("400 for invalid JSON", async () => {
    const res = await createTestApp().handlers.createOutfit(jsonRequest(BASE, "{oops"));
    expect((await body(res)).code).toBe("invalid_json");
  });

  it("400 for duplicate items", async () => {
    const app = createTestApp();
    const personImageId = await upload(app, "person");
    const item = await upload(app, "garment");
    const res = await app.handlers.createOutfit(jsonRequest(BASE, { personImageId, itemImageIds: [item, item] }));
    expect((await body(res)).code).toBe("duplicate_item");
  });

  it("404 for unknown images", async () => {
    const res = await createTestApp().handlers.createOutfit(jsonRequest(BASE, { personImageId: "a".repeat(24), itemImageIds: ["b".repeat(24)] }));
    expect(res.status).toBe(404);
  });

  it("reports a missing billing on the image model without failing the outfit", async () => {
    const app = createTestApp();
    app.gemini.dress = async () => {
      throw new Error("Şəkil modeli üçün pulsuz limit yoxdur ... billing");
    };
    const { data } = await start(app, 1);
    await app.flush();
    const o = (await body<{ outfit: Record<string, unknown> }>(await app.handlers.getOutfit(new Request(BASE), data.outfit.id))).outfit;
    expect(o.status).toBe("completed");
    expect(o.resultImageUrl).toBeNull();
    expect(String(o.dressError)).toMatch(/billing/);
    expect(o.advice).not.toBeNull();
  });
});

describe("failed outfit label", () => {
  it("shows Xəta instead of Hazırdır when the outfit failed", async () => {
    const app = createTestApp();
    app.gemini.analyze = async () => {
      throw new Error("boom");
    };
    const { data } = await start(app, 1);
    await app.flush();
    const o = (await body<{ outfit: Record<string, unknown> }>(await app.handlers.getOutfit(new Request(BASE), data.outfit.id))).outfit;
    expect(o.status).toBe("failed");
    expect(o.stageLabel).toBe("Xəta");
    expect(o.error).toBe("boom");
  });
});

describe("GET /api/outfits", () => {
  it("lists newest first", async () => {
    const app = createTestApp();
    const a = await start(app, 1);
    const b = await start(app, 1);
    await app.flush();
    const data = await body<{ outfits: Array<{ id: string }> }>(await app.handlers.listOutfits(new Request(`${BASE}/api/outfits`)));
    expect(data.outfits.map((o) => o.id)).toEqual([b.data.outfit.id, a.data.outfit.id]);
  });

  it("applies the limit", async () => {
    const app = createTestApp();
    await start(app, 1);
    await start(app, 1);
    await app.flush();
    const data = await body<{ outfits: unknown[] }>(await app.handlers.listOutfits(new Request(`${BASE}/api/outfits?limit=1`)));
    expect(data.outfits).toHaveLength(1);
  });

  it.each(["0", "501", "abc", "1.5"])("400 for limit=%s", async (limit) => {
    const res = await createTestApp().handlers.listOutfits(new Request(`${BASE}/api/outfits?limit=${limit}`));
    expect(res.status).toBe(400);
  });
});

describe("GET /api/outfits/:id", () => {
  it("400 for a bad id", async () => {
    expect((await createTestApp().handlers.getOutfit(new Request(BASE), "x")).status).toBe(400);
  });
  it("404 for an unknown id", async () => {
    expect((await createTestApp().handlers.getOutfit(new Request(BASE), "a".repeat(24))).status).toBe(404);
  });
});

describe("toOutfitDto", () => {
  it("maps items by image id even if analysis order differs", () => {
    const now = new Date();
    const dto = toOutfitDto({
      id: "a".repeat(24),
      personImageId: "p".padStart(24, "0"),
      itemImageIds: ["1".padStart(24, "0"), "2".padStart(24, "0")],
      status: "completed",
      stage: "done",
      items: [
        { imageId: "2".padStart(24, "0"), type: "shoes", name: "Ayaqqabı", description: "d", color: "qara", isClothing: true },
        { imageId: "1".padStart(24, "0"), type: "hat", name: "Papaq", description: "d", color: "ağ", isClothing: true },
      ],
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
    });
    expect(dto.items.map((i) => i.name)).toEqual(["Papaq", "Ayaqqabı"]);
    expect(dto.items[0].typeLabel).toBe("Papaq / şapka");
    expect(dto.createdAt).toBe(now.toISOString());
  });
});

/**
 * HTTP-level tests: real Request/Response objects go through the same handlers
 * the Next.js routes use, with in-memory storage and fake providers.
 */
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { AppError } from "@/lib/errors";
import { MAX_UPLOAD_BYTES } from "@/lib/images/process";
import { errorResponse, imageUrl, toTryOnDto } from "@/server/handlers";
import { createTestApp, FakeProvider, jsonRequest, makeImage, multipartRequest, type TestApp } from "../helpers";

const BASE = "http://localhost";

async function body<T = Record<string, unknown>>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

function file(buffer: Buffer, name = "photo.jpg", type = "image/jpeg") {
  return new File([new Uint8Array(buffer)], name, { type });
}

async function upload(app: TestApp, kind: "person" | "garment", buffer?: Buffer) {
  const res = await app.handlers.uploadImage(multipartRequest({ kind, file: file(buffer ?? (await makeImage())) }));
  return { res, data: await body<{ id: string; url: string; width: number; height: number; kind: string; sizeBytes: number }>(res) };
}

async function startRun(app: TestApp, providerIds = ["a", "b"], category = "top") {
  const p = await upload(app, "person");
  const g = await upload(app, "garment");
  const res = await app.handlers.createTryOns(
    jsonRequest(`${BASE}/api/tryons`, { personImageId: p.data.id, garmentImageId: g.data.id, category, providerIds }),
  );
  return { res, data: await body<{ batchId: string; tryons: Array<Record<string, unknown> & { id: string }> }>(res), person: p.data, garment: g.data };
}

describe("GET /api/providers", () => {
  it("lists provider info without functions", async () => {
    const app = createTestApp();
    const res = await app.handlers.listProviders();
    expect(res.status).toBe(200);
    const data = await body<{ providers: Array<Record<string, unknown>> }>(res);
    expect(data.providers.map((p) => p.id)).toEqual(["a", "b"]);
    expect(Object.keys(data.providers[0]).sort()).toEqual(
      ["description", "estimatedCostUsd", "id", "isMock", "label", "supportedCategories"].sort(),
    );
  });
});

describe("POST /api/images", () => {
  it.each(["person", "garment"] as const)("uploads a %s image → 201", async (kind) => {
    const app = createTestApp();
    const { res, data } = await upload(app, kind);
    expect(res.status).toBe(201);
    expect(data.kind).toBe(kind);
    expect(data.url).toBe(imageUrl(data.id));
    expect(data.width).toBe(600);
    expect(data.height).toBe(800);
  });

  it.each(["png", "webp"] as const)("accepts %s", async (fmt) => {
    const { res } = await upload(createTestApp(), "person", await makeImage(500, 500, fmt));
    expect(res.status).toBe(201);
  });

  it("rejects a missing kind", async () => {
    const res = await createTestApp().handlers.uploadImage(multipartRequest({ file: file(await makeImage()) }));
    expect(res.status).toBe(400);
    expect((await body(res)).code).toBe("invalid_kind");
  });

  it("rejects kind=result (only the server makes results)", async () => {
    const res = await createTestApp().handlers.uploadImage(multipartRequest({ kind: "result", file: file(await makeImage()) }));
    expect(res.status).toBe(400);
  });

  it("rejects a missing file", async () => {
    const res = await createTestApp().handlers.uploadImage(multipartRequest({ kind: "person" }));
    expect(res.status).toBe(400);
    expect((await body(res)).code).toBe("missing_file");
  });

  it("rejects a file sent as a text field", async () => {
    const res = await createTestApp().handlers.uploadImage(multipartRequest({ kind: "person", file: "not a file" }));
    expect((await body(res)).code).toBe("missing_file");
  });

  it("rejects a JSON body", async () => {
    const res = await createTestApp().handlers.uploadImage(jsonRequest(`${BASE}/api/images`, { kind: "person" }));
    expect(res.status).toBe(400);
    expect((await body(res)).code).toBe("invalid_form");
  });

  it("rejects a non-image with 415", async () => {
    const res = await createTestApp().handlers.uploadImage(
      multipartRequest({ kind: "person", file: file(Buffer.from("%PDF-1.4 fake"), "doc.pdf", "application/pdf") }),
    );
    expect(res.status).toBe(415);
  });

  it("does not trust the file name or declared type", async () => {
    const res = await createTestApp().handlers.uploadImage(
      multipartRequest({ kind: "person", file: file(Buffer.from("text"), "photo.jpg", "image/jpeg") }),
    );
    expect(res.status).toBe(415);
  });

  it("rejects a too small image", async () => {
    const { res } = await upload(createTestApp(), "person", await makeImage(100, 100));
    expect(res.status).toBe(400);
  });

  it("rejects a huge request early by Content-Length with 413", async () => {
    const req = new Request(`${BASE}/api/images`, {
      method: "POST",
      headers: { "content-length": String(MAX_UPLOAD_BYTES * 2), "content-type": "multipart/form-data; boundary=x" },
      body: "x",
    });
    const res = await createTestApp().handlers.uploadImage(req);
    expect(res.status).toBe(413);
  });

  it("rejects an oversized file with 413", async () => {
    const res = await createTestApp().handlers.uploadImage(
      multipartRequest({ kind: "person", file: file(Buffer.alloc(MAX_UPLOAD_BYTES + 10)) }),
    );
    expect(res.status).toBe(413);
  });

  it("error responses are JSON with error and code", async () => {
    const res = await createTestApp().handlers.uploadImage(multipartRequest({ kind: "person" }));
    expect(res.headers.get("content-type")).toContain("application/json");
    const data = await body(res);
    expect(typeof data.error).toBe("string");
    expect(typeof data.code).toBe("string");
  });
});

describe("GET /api/images/:id", () => {
  it("serves the stored JPEG with cache headers", async () => {
    const app = createTestApp();
    const { data } = await upload(app, "person");
    const res = await app.handlers.getImage(new Request(`${BASE}${data.url}`), data.id);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/jpeg");
    expect(res.headers.get("cache-control")).toContain("immutable");
    const bytes = Buffer.from(await res.arrayBuffer());
    expect(bytes.length).toBe(data.sizeBytes);
    expect(Number(res.headers.get("content-length"))).toBe(bytes.length);
    expect((await sharp(bytes).metadata()).format).toBe("jpeg");
  });

  it("404 for an unknown id", async () => {
    const res = await createTestApp().handlers.getImage(new Request(BASE), "a".repeat(24));
    expect(res.status).toBe(404);
  });

  it.each(["abc", "../../etc/passwd", "A".repeat(24), ""])("400 for invalid id %j", async (id) => {
    const res = await createTestApp().handlers.getImage(new Request(BASE), id);
    expect(res.status).toBe(400);
    expect((await body(res)).code).toBe("invalid_id");
  });
});

describe("POST /api/tryons", () => {
  it("returns 202 with pending try-ons and image URLs", async () => {
    const app = createTestApp();
    const { res, data, person, garment } = await startRun(app);
    expect(res.status).toBe(202);
    expect(data.batchId).toMatch(/^[0-9a-f-]{36}$/);
    expect(data.tryons).toHaveLength(2);
    for (const t of data.tryons) {
      expect(t.status).toBe("pending");
      expect(t.personImageUrl).toBe(person.url);
      expect(t.garmentImageUrl).toBe(garment.url);
      expect(t.resultImageUrl).toBeNull();
      expect(t.rating).toBeNull();
    }
    expect(data.tryons.map((t) => t.providerLabel)).toEqual(["Fake a", "Fake b"]);
    await app.flush();
  });

  it("finishes in the background", async () => {
    const app = createTestApp();
    const { data } = await startRun(app);
    await app.flush();
    const res = await app.handlers.getTryOn(new Request(BASE), data.tryons[0].id);
    const t = (await body<{ tryon: Record<string, unknown> }>(res)).tryon;
    expect(t.status).toBe("completed");
    expect(String(t.resultImageUrl)).toMatch(/^\/api\/images\/[a-f0-9]{24}$/);
    expect(typeof t.durationMs).toBe("number");
  });

  it("the result image can be downloaded", async () => {
    const app = createTestApp();
    const { data } = await startRun(app, ["a"]);
    await app.flush();
    const t = (await body<{ tryon: { resultImageUrl: string } }>(await app.handlers.getTryOn(new Request(BASE), data.tryons[0].id))).tryon;
    const id = t.resultImageUrl.split("/").pop()!;
    const res = await app.handlers.getImage(new Request(BASE), id);
    expect(res.status).toBe(200);
  });

  it("400 for invalid JSON", async () => {
    const res = await createTestApp().handlers.createTryOns(jsonRequest(`${BASE}/api/tryons`, "{not json"));
    expect(res.status).toBe(400);
    expect((await body(res)).code).toBe("invalid_json");
  });

  it.each([
    [{}, /personImageId/],
    [{ personImageId: "a".repeat(24), garmentImageId: "b".repeat(24), category: "hat", providerIds: ["a"] }, /category/],
    [{ personImageId: "a".repeat(24), garmentImageId: "b".repeat(24), category: "top", providerIds: [] }, /Ən azı bir AI/],
    [{ personImageId: "a".repeat(24), garmentImageId: "b".repeat(24), category: "top", providerIds: ["a", "a"] }, /iki dəfə/],
  ])("400 validation for %j", async (payload, message) => {
    const res = await createTestApp().handlers.createTryOns(jsonRequest(`${BASE}/api/tryons`, payload));
    expect(res.status).toBe(400);
    const data = await body(res);
    expect(data.code).toBe("validation");
    expect(String(data.error)).toMatch(message);
  });

  it("404 when images do not exist", async () => {
    const res = await createTestApp().handlers.createTryOns(
      jsonRequest(`${BASE}/api/tryons`, { personImageId: "a".repeat(24), garmentImageId: "b".repeat(24), category: "top", providerIds: ["a"] }),
    );
    expect(res.status).toBe(404);
  });

  it("400 for an unknown provider", async () => {
    const { res } = await startRun(createTestApp(), ["nope"]);
    expect(res.status).toBe(400);
  });

  it("supports every category", async () => {
    for (const c of ["top", "bottom", "full"]) {
      const app = createTestApp();
      const { res } = await startRun(app, ["a"], c);
      expect(res.status).toBe(202);
      await app.flush();
    }
  });
});

describe("GET /api/tryons", () => {
  async function seeded() {
    const app = createTestApp({ providers: [new FakeProvider("a"), new FakeProvider("b"), new FakeProvider("c")] });
    const first = await startRun(app, ["a", "b"]);
    const second = await startRun(app, ["c"]);
    await app.flush();
    return { app, first, second };
  }

  it("lists newest first", async () => {
    const { app, second } = await seeded();
    const res = await app.handlers.listTryOns(new Request(`${BASE}/api/tryons`));
    const data = await body<{ tryons: Array<{ id: string }> }>(res);
    expect(data.tryons).toHaveLength(3);
    expect(data.tryons[0].id).toBe(second.data.tryons[0].id);
  });

  it("filters by provider", async () => {
    const { app } = await seeded();
    const data = await body<{ tryons: Array<{ providerId: string }> }>(await app.handlers.listTryOns(new Request(`${BASE}/api/tryons?providerId=b`)));
    expect(data.tryons.map((t) => t.providerId)).toEqual(["b"]);
  });

  it("filters by batch", async () => {
    const { app, first } = await seeded();
    const data = await body<{ tryons: unknown[] }>(await app.handlers.listTryOns(new Request(`${BASE}/api/tryons?batchId=${first.data.batchId}`)));
    expect(data.tryons).toHaveLength(2);
  });

  it("filters by status", async () => {
    const { app } = await seeded();
    const data = await body<{ tryons: unknown[] }>(await app.handlers.listTryOns(new Request(`${BASE}/api/tryons?status=failed`)));
    expect(data.tryons).toHaveLength(0);
  });

  it("filters by rated", async () => {
    const { app, first } = await seeded();
    await app.handlers.rateTryOn(jsonRequest(BASE, { overall: 4 }, "PUT"), first.data.tryons[0].id);
    const rated = await body<{ tryons: unknown[] }>(await app.handlers.listTryOns(new Request(`${BASE}/api/tryons?rated=true`)));
    const unrated = await body<{ tryons: unknown[] }>(await app.handlers.listTryOns(new Request(`${BASE}/api/tryons?rated=false`)));
    expect(rated.tryons).toHaveLength(1);
    expect(unrated.tryons).toHaveLength(2);
  });

  it("fetches by ids in the given order (used by UI polling)", async () => {
    const { app, first, second } = await seeded();
    const ids = [second.data.tryons[0].id, first.data.tryons[1].id];
    const data = await body<{ tryons: Array<{ id: string }> }>(await app.handlers.listTryOns(new Request(`${BASE}/api/tryons?ids=${ids.join(",")}`)));
    expect(data.tryons.map((t) => t.id)).toEqual(ids);
  });

  it("applies the limit", async () => {
    const { app } = await seeded();
    const data = await body<{ tryons: unknown[] }>(await app.handlers.listTryOns(new Request(`${BASE}/api/tryons?limit=1`)));
    expect(data.tryons).toHaveLength(1);
  });

  it.each(["limit=0", "limit=abc", "status=weird", "ids=bad", "rated=maybe"])("400 for ?%s", async (q) => {
    const res = await createTestApp().handlers.listTryOns(new Request(`${BASE}/api/tryons?${q}`));
    expect(res.status).toBe(400);
  });
});

describe("GET /api/tryons/:id", () => {
  it("404 for an unknown id", async () => {
    expect((await createTestApp().handlers.getTryOn(new Request(BASE), "a".repeat(24))).status).toBe(404);
  });
  it("400 for an invalid id", async () => {
    expect((await createTestApp().handlers.getTryOn(new Request(BASE), "x")).status).toBe(400);
  });
});

describe("PUT /api/tryons/:id/rating", () => {
  it("saves a rating", async () => {
    const app = createTestApp();
    const { data } = await startRun(app, ["a"]);
    await app.flush();
    const res = await app.handlers.rateTryOn(
      jsonRequest(BASE, { overall: 4, criteria: { garment: 5, identity: 3 }, note: " loqo yaxşıdır " }, "PUT"),
      data.tryons[0].id,
    );
    expect(res.status).toBe(200);
    const t = (await body<{ tryon: { rating: { overall: number; criteria: object; note: string; ratedAt: string } } }>(res)).tryon;
    expect(t.rating.overall).toBe(4);
    expect(t.rating.criteria).toEqual({ garment: 5, identity: 3 });
    expect(t.rating.note).toBe("loqo yaxşıdır");
    expect(new Date(t.rating.ratedAt).toString()).not.toBe("Invalid Date");
  });

  it("409 while the try-on is still running", async () => {
    const app = createTestApp();
    const { data } = await startRun(app, ["a"]);
    const res = await app.handlers.rateTryOn(jsonRequest(BASE, { overall: 3 }, "PUT"), data.tryons[0].id);
    expect(res.status).toBe(409);
    await app.flush();
  });

  it.each([{ overall: 0 }, { overall: 6 }, { overall: 2.5 }, {}, { overall: 3, criteria: { smell: 2 } }])(
    "400 for %j",
    async (payload) => {
      const app = createTestApp();
      const { data } = await startRun(app, ["a"]);
      await app.flush();
      const res = await app.handlers.rateTryOn(jsonRequest(BASE, payload, "PUT"), data.tryons[0].id);
      expect(res.status).toBe(400);
    },
  );

  it("400 for an invalid id before reading the body", async () => {
    const res = await createTestApp().handlers.rateTryOn(jsonRequest(BASE, "garbage", "PUT"), "bad-id");
    expect((await body(res)).code).toBe("invalid_id");
  });

  it("404 for an unknown id", async () => {
    const res = await createTestApp().handlers.rateTryOn(jsonRequest(BASE, { overall: 3 }, "PUT"), "a".repeat(24));
    expect(res.status).toBe(404);
  });
});

describe("GET /api/stats", () => {
  it("returns overall and per-provider stats with labels", async () => {
    const app = createTestApp();
    const { data } = await startRun(app, ["a", "b"]);
    await app.flush();
    await app.handlers.rateTryOn(jsonRequest(BASE, { overall: 2 }, "PUT"), data.tryons[0].id);
    await app.handlers.rateTryOn(jsonRequest(BASE, { overall: 5 }, "PUT"), data.tryons[1].id);

    const stats = await body<{
      overall: { total: number; rated: number; totalCostUsd: number };
      providers: Array<{ providerId: string; providerLabel: string; avgOverall: number }>;
    }>(await app.handlers.stats());
    expect(stats.overall).toMatchObject({ total: 2, rated: 2, totalCostUsd: 0.15 });
    expect(stats.providers.map((p) => [p.providerId, p.providerLabel, p.avgOverall])).toEqual([
      ["b", "Fake b", 5],
      ["a", "Fake a", 2],
    ]);
  });

  it("works with no data", async () => {
    const res = await createTestApp().handlers.stats();
    expect(res.status).toBe(200);
    expect((await body<{ overall: { total: number } }>(res)).overall.total).toBe(0);
  });
});

describe("full flow with a failing provider", () => {
  it("one model fails, the other succeeds, stats reflect both", async () => {
    const broken = new FakeProvider("broken");
    broken.behavior = async () => {
      throw new Error("fal submit failed (HTTP 401): Invalid API key");
    };
    const app = createTestApp({ providers: [new FakeProvider("ok"), broken] });
    const { data } = await startRun(app, ["ok", "broken"]);
    await app.flush();

    const list = await body<{ tryons: Array<{ providerId: string; status: string; error: string | null }> }>(
      await app.handlers.listTryOns(new Request(`${BASE}/api/tryons?ids=${data.tryons.map((t) => t.id).join(",")}`)),
    );
    expect(list.tryons.map((t) => [t.providerId, t.status])).toEqual([
      ["ok", "completed"],
      ["broken", "failed"],
    ]);
    expect(list.tryons[1].error).toMatch(/Invalid API key/);

    const stats = await body<{ providers: Array<{ providerId: string; successRate: number }> }>(await app.handlers.stats());
    expect(stats.providers.find((p) => p.providerId === "broken")?.successRate).toBe(0);
    expect(stats.providers.find((p) => p.providerId === "ok")?.successRate).toBe(1);
  });
});

describe("errorResponse / toTryOnDto", () => {
  it("maps AppError to its status", async () => {
    const res = errorResponse(new AppError(418, "teapot", "tea"));
    expect(res.status).toBe(418);
    expect(await body(res)).toEqual({ error: "teapot", code: "tea" });
  });

  it("maps unknown errors to 500 with a short detail", async () => {
    const orig = console.error;
    console.error = () => {};
    try {
      const res = errorResponse(new Error("db exploded"));
      expect(res.status).toBe(500);
      const data = await body(res);
      expect(data.code).toBe("internal");
      expect(data.detail).toBe("db exploded");
    } finally {
      console.error = orig;
    }
  });

  it("falls back to the provider id when the provider is unknown", () => {
    const now = new Date();
    const dto = toTryOnDto({
      id: "a".repeat(24),
      batchId: "b",
      personImageId: "p".repeat(24),
      garmentImageId: "g".repeat(24),
      category: "top",
      providerId: "gone",
      status: "failed",
      resultImageId: null,
      error: "x",
      durationMs: 1,
      costUsd: null,
      rating: null,
      createdAt: now,
      updatedAt: now,
    });
    expect(dto.providerLabel).toBe("gone");
    expect(dto.createdAt).toBe(now.toISOString());
  });
});

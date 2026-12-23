import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { AppError } from "@/lib/errors";
import { createTestApp, FakeProvider, makeImage, uploadPair } from "../helpers";

async function code(p: Promise<unknown>): Promise<{ status: number; code: string } | null> {
  const e = await p.then(
    () => null,
    (err) => err,
  );
  if (!e) return null;
  if (!(e instanceof AppError)) throw e;
  return { status: e.status, code: e.code };
}

describe("uploadImage / readImage", () => {
  it("stores a normalized JPEG and its metadata", async () => {
    const app = createTestApp();
    const rec = await app.service.uploadImage(await makeImage(2000, 2500, "png"), "person");
    expect(rec).toMatchObject({ kind: "person", mimeType: "image/jpeg", height: 1024 });
    const { buffer } = await app.service.readImage(rec.id);
    expect((await sharp(buffer).metadata()).format).toBe("jpeg");
    expect(buffer.length).toBe(rec.sizeBytes);
  });

  it("does not store anything when the image is invalid", async () => {
    const app = createTestApp();
    await expect(app.service.uploadImage(Buffer.from("junk"), "person")).rejects.toBeInstanceOf(AppError);
    expect(app.storage.size).toBe(0);
    expect(await app.repo.listTryOns()).toHaveLength(0);
  });

  it("readImage: 404 for an unknown id", async () => {
    expect(await code(createTestApp().service.readImage("a".repeat(24)))).toEqual({ status: 404, code: "not_found" });
  });

  it("readImage: 404 when the file is missing on disk", async () => {
    const app = createTestApp();
    const rec = await app.service.uploadImage(await makeImage(), "person");
    await app.storage.remove(rec.storageKey);
    expect(await code(app.service.readImage(rec.id))).toEqual({ status: 404, code: "not_found" });
  });
});

describe("createRun validation", () => {
  it.each([
    ["missing person", (ids: { p: string; g: string }) => ({ ...ids, p: "c".repeat(24) }), 404],
    ["missing garment", (ids: { p: string; g: string }) => ({ ...ids, g: "c".repeat(24) }), 404],
  ])("%s → %i", async (_n, mutate, status) => {
    const app = createTestApp();
    const { person, garment } = await uploadPair(app);
    const { p, g } = mutate({ p: person.id, g: garment.id });
    const r = await code(app.service.createRun({ personImageId: p, garmentImageId: g, category: "top", providerIds: ["a"] }));
    expect(r?.status).toBe(status);
  });

  it("rejects swapped images", async () => {
    const app = createTestApp();
    const { person, garment } = await uploadPair(app);
    const r = await code(
      app.service.createRun({ personImageId: garment.id, garmentImageId: person.id, category: "top", providerIds: ["a"] }),
    );
    expect(r).toEqual({ status: 400, code: "wrong_image_kind" });
  });

  it("rejects the same image used for both", async () => {
    const app = createTestApp();
    const { person } = await uploadPair(app);
    const r = await code(
      app.service.createRun({ personImageId: person.id, garmentImageId: person.id, category: "top", providerIds: ["a"] }),
    );
    expect(r?.code).toBe("wrong_image_kind");
  });

  it("rejects an unknown provider and creates nothing", async () => {
    const app = createTestApp();
    const { person, garment } = await uploadPair(app);
    const r = await code(
      app.service.createRun({ personImageId: person.id, garmentImageId: garment.id, category: "top", providerIds: ["a", "ghost"] }),
    );
    expect(r).toEqual({ status: 400, code: "unknown_provider" });
    expect(await app.repo.listTryOns()).toHaveLength(0);
    expect(app.tasks).toHaveLength(0);
  });

  it("rejects a category the provider does not support", async () => {
    const app = createTestApp({ providers: [new FakeProvider("tops-only", 0.01, ["top"])] });
    const { person, garment } = await uploadPair(app);
    const r = await code(
      app.service.createRun({ personImageId: person.id, garmentImageId: garment.id, category: "bottom", providerIds: ["tops-only"] }),
    );
    expect(r).toEqual({ status: 400, code: "unsupported_category" });
  });
});

describe("createRun + background run", () => {
  it("creates one pending try-on per provider with a shared batch id", async () => {
    const app = createTestApp();
    const { person, garment } = await uploadPair(app);
    const run = await app.service.createRun({
      personImageId: person.id,
      garmentImageId: garment.id,
      category: "full",
      providerIds: ["a", "b"],
    });
    expect(run.tryons).toHaveLength(2);
    expect(run.tryons.map((t) => t.providerId)).toEqual(["a", "b"]);
    expect(run.tryons.every((t) => t.status === "pending" && t.batchId === run.batchId && t.category === "full")).toBe(true);
    expect(app.tasks).toHaveLength(1);
  });

  it("completes every try-on, stores the result image, duration and cost", async () => {
    let clock = 1_000;
    const app = createTestApp({ now: () => (clock += 250) });
    const { person, garment } = await uploadPair(app);
    const run = await app.service.createRun({ personImageId: person.id, garmentImageId: garment.id, category: "top", providerIds: ["a", "b"] });
    await app.flush();

    const done = await app.service.getTryOns(run.tryons.map((t) => t.id));
    for (const t of done) {
      expect(t.status).toBe("completed");
      expect(t.error).toBeNull();
      expect(t.resultImageId).toMatch(/^[a-f0-9]{24}$/);
      expect(t.durationMs).toBeGreaterThan(0);
      const img = await app.service.readImage(t.resultImageId!);
      expect(img.record.kind).toBe("result");
      expect((await sharp(img.buffer).metadata()).format).toBe("jpeg");
    }
    expect(done.map((t) => t.costUsd)).toEqual([0.05, 0.1]);
  });

  it("passes the stored images, mime type, category and a signal to the provider", async () => {
    const app = createTestApp();
    const { person, garment } = await uploadPair(app);
    await app.service.createRun({ personImageId: person.id, garmentImageId: garment.id, category: "bottom", providerIds: ["a"] });
    await app.flush();
    const call = app.providers[0].calls[0];
    expect(call.category).toBe("bottom");
    expect(call.person.mimeType).toBe("image/jpeg");
    expect(call.person.buffer.equals((await app.service.readImage(person.id)).buffer)).toBe(true);
    expect(call.garment.buffer.equals((await app.service.readImage(garment.id)).buffer)).toBe(true);
    expect(call.signal).toBeInstanceOf(AbortSignal);
  });

  it("uses the provider's estimate when the output has no cost", async () => {
    const p = new FakeProvider("a", 0.033);
    p.behavior = async () => ({ image: await makeImage(300, 400), costUsd: null });
    const app = createTestApp({ providers: [p] });
    const { person, garment } = await uploadPair(app);
    const run = await app.service.createRun({ personImageId: person.id, garmentImageId: garment.id, category: "top", providerIds: ["a"] });
    await app.flush();
    expect((await app.service.getTryOn(run.tryons[0].id)).costUsd).toBe(0.033);
  });

  it("records a provider error as failed without affecting the others", async () => {
    const bad = new FakeProvider("bad");
    bad.behavior = async () => {
      throw new Error("fal request failed: content_policy: NSFW");
    };
    const app = createTestApp({ providers: [new FakeProvider("good"), bad] });
    const { person, garment } = await uploadPair(app);
    const run = await app.service.createRun({ personImageId: person.id, garmentImageId: garment.id, category: "top", providerIds: ["good", "bad"] });
    await app.flush();
    const [good, failed] = await app.service.getTryOns(run.tryons.map((t) => t.id));
    expect(good.status).toBe("completed");
    expect(failed.status).toBe("failed");
    expect(failed.error).toContain("NSFW");
    expect(failed.resultImageId).toBeNull();
    expect(failed.costUsd).toBeNull();
    expect(failed.durationMs).not.toBeNull();
  });

  it("fails when the provider returns an unreadable image", async () => {
    const p = new FakeProvider("a");
    p.behavior = async () => ({ image: Buffer.from("not an image"), costUsd: 0.05 });
    const app = createTestApp({ providers: [p] });
    const { person, garment } = await uploadPair(app);
    const run = await app.service.createRun({ personImageId: person.id, garmentImageId: garment.id, category: "top", providerIds: ["a"] });
    await app.flush();
    expect((await app.service.getTryOn(run.tryons[0].id)).status).toBe("failed");
  });

  it("fails when the provider returns an empty image", async () => {
    const p = new FakeProvider("a");
    p.behavior = async () => ({ image: Buffer.alloc(0), costUsd: 0 });
    const app = createTestApp({ providers: [p] });
    const { person, garment } = await uploadPair(app);
    const run = await app.service.createRun({ personImageId: person.id, garmentImageId: garment.id, category: "top", providerIds: ["a"] });
    await app.flush();
    expect((await app.service.getTryOn(run.tryons[0].id)).error).toMatch(/empty/);
  });

  it("times out slow providers with a readable message", async () => {
    const slow = new FakeProvider("slow");
    slow.behavior = (input) =>
      new Promise((_resolve, reject) => {
        input.signal?.addEventListener("abort", () => reject(input.signal?.reason));
      });
    const app = createTestApp({ providers: [slow], timeoutMs: 50 });
    const { person, garment } = await uploadPair(app);
    const run = await app.service.createRun({ personImageId: person.id, garmentImageId: garment.id, category: "top", providerIds: ["slow"] });
    await app.flush();
    const t = await app.service.getTryOn(run.tryons[0].id);
    expect(t.status).toBe("failed");
    expect(t.error).toMatch(/Vaxt bitdi/);
  });

  it("truncates very long error messages", async () => {
    const p = new FakeProvider("a");
    p.behavior = async () => {
      throw new Error("x".repeat(5000));
    };
    const app = createTestApp({ providers: [p] });
    const { person, garment } = await uploadPair(app);
    const run = await app.service.createRun({ personImageId: person.id, garmentImageId: garment.id, category: "top", providerIds: ["a"] });
    await app.flush();
    expect((await app.service.getTryOn(run.tryons[0].id)).error!.length).toBeLessThanOrEqual(1000);
  });

  it("handles non-Error throws", async () => {
    const p = new FakeProvider("a");
    p.behavior = async () => {
      throw { reason: "weird" };
    };
    const app = createTestApp({ providers: [p] });
    const { person, garment } = await uploadPair(app);
    const run = await app.service.createRun({ personImageId: person.id, garmentImageId: garment.id, category: "top", providerIds: ["a"] });
    await app.flush();
    expect((await app.service.getTryOn(run.tryons[0].id)).error).toContain("weird");
  });

  it("fails cleanly if an input image file disappeared", async () => {
    const app = createTestApp();
    const { person, garment } = await uploadPair(app);
    await app.storage.remove(person.storageKey);
    const run = await app.service.createRun({ personImageId: person.id, garmentImageId: garment.id, category: "top", providerIds: ["a"] });
    await app.flush();
    const t = await app.service.getTryOn(run.tryons[0].id);
    expect(t.status).toBe("failed");
    expect(app.providers[0].calls).toHaveLength(0);
  });

  it("runs providers in parallel", async () => {
    const order: string[] = [];
    const mk = (id: string, ms: number) => {
      const p = new FakeProvider(id);
      p.behavior = async () => {
        order.push(`start:${id}`);
        await new Promise((r) => setTimeout(r, ms));
        order.push(`end:${id}`);
        return { image: await makeImage(300, 400), costUsd: 0 };
      };
      return p;
    };
    const app = createTestApp({ providers: [mk("slow", 60), mk("fast", 5)] });
    const { person, garment } = await uploadPair(app);
    await app.service.createRun({ personImageId: person.id, garmentImageId: garment.id, category: "top", providerIds: ["slow", "fast"] });
    await app.flush();
    expect(order.indexOf("start:fast")).toBeLessThan(order.indexOf("end:slow"));
  });
});

describe("runTryOn idempotency", () => {
  it("does not run a completed try-on again", async () => {
    const app = createTestApp();
    const { person, garment } = await uploadPair(app);
    const run = await app.service.createRun({ personImageId: person.id, garmentImageId: garment.id, category: "top", providerIds: ["a"] });
    await app.flush();
    const again = await app.service.runTryOn(run.tryons[0].id);
    expect(again?.status).toBe("completed");
    expect(app.providers[0].calls).toHaveLength(1);
  });

  it("two concurrent runs of the same id call the provider once", async () => {
    const app = createTestApp();
    const { person, garment } = await uploadPair(app);
    const [t] = await app.repo.createTryOns([
      { batchId: "x", personImageId: person.id, garmentImageId: garment.id, category: "top", providerId: "a" },
    ]);
    await Promise.all([app.service.runTryOn(t.id), app.service.runTryOn(t.id), app.service.runTryOn(t.id)]);
    expect(app.providers[0].calls).toHaveLength(1);
  });

  it("returns null for an unknown id", async () => {
    expect(await createTestApp().service.runTryOn("f".repeat(24))).toBeNull();
  });

  it("fails a try-on whose provider was removed", async () => {
    const app = createTestApp();
    const { person, garment } = await uploadPair(app);
    const [t] = await app.repo.createTryOns([
      { batchId: "x", personImageId: person.id, garmentImageId: garment.id, category: "top", providerId: "removed" },
    ]);
    const r = await app.service.runTryOn(t.id);
    expect(r?.status).toBe("failed");
    expect(r?.error).toMatch(/not available/);
  });
});

describe("failStaleRuns", () => {
  it("fails only old pending/processing runs", async () => {
    let now = Date.now();
    const app = createTestApp({ timeoutMs: 1000, now: () => now });
    const { person, garment } = await uploadPair(app);
    const base = { batchId: "x", personImageId: person.id, garmentImageId: garment.id, category: "top" as const, providerId: "a" };
    const [p, q, done] = await app.repo.createTryOns([base, base, base]);
    await app.repo.updateTryOn(q.id, { status: "processing" });
    await app.repo.updateTryOn(done.id, { status: "completed" });

    expect(await app.service.failStaleRuns()).toBe(0);
    now += 10_000;
    expect(await app.service.failStaleRuns()).toBe(2);

    expect((await app.service.getTryOn(p.id)).status).toBe("failed");
    expect((await app.service.getTryOn(q.id)).error).toMatch(/Yarımçıq/);
    expect((await app.service.getTryOn(done.id)).status).toBe("completed");
  });
});

describe("rate", () => {
  async function completedTryOn() {
    const app = createTestApp();
    const { person, garment } = await uploadPair(app);
    const run = await app.service.createRun({ personImageId: person.id, garmentImageId: garment.id, category: "top", providerIds: ["a"] });
    await app.flush();
    return { app, id: run.tryons[0].id };
  }

  it("saves a rating on a completed try-on", async () => {
    const { app, id } = await completedTryOn();
    const t = await app.service.rate(id, { overall: 4, criteria: { garment: 5 }, note: "yaxşı" });
    expect(t.rating).toMatchObject({ overall: 4, criteria: { garment: 5 }, note: "yaxşı" });
    expect(t.rating?.ratedAt).toBeInstanceOf(Date);
  });

  it("overwrites an earlier rating", async () => {
    const { app, id } = await completedTryOn();
    await app.service.rate(id, { overall: 1, criteria: {}, note: "" });
    const t = await app.service.rate(id, { overall: 5, criteria: {}, note: "" });
    expect(t.rating?.overall).toBe(5);
  });

  it("409 for a pending try-on", async () => {
    const app = createTestApp();
    const { person, garment } = await uploadPair(app);
    const run = await app.service.createRun({ personImageId: person.id, garmentImageId: garment.id, category: "top", providerIds: ["a"] });
    expect(await code(app.service.rate(run.tryons[0].id, { overall: 3, criteria: {}, note: "" }))).toEqual({ status: 409, code: "conflict" });
    await app.flush();
  });

  it("409 for a failed try-on", async () => {
    const p = new FakeProvider("a");
    p.behavior = async () => {
      throw new Error("x");
    };
    const app = createTestApp({ providers: [p] });
    const { person, garment } = await uploadPair(app);
    const run = await app.service.createRun({ personImageId: person.id, garmentImageId: garment.id, category: "top", providerIds: ["a"] });
    await app.flush();
    const err = await app.service.rate(run.tryons[0].id, { overall: 3, criteria: {}, note: "" }).catch((e) => e);
    expect(err.status).toBe(409);
    expect(err.message).toMatch(/Uğursuz/);
  });

  it("404 for an unknown id", async () => {
    expect((await code(createTestApp().service.rate("f".repeat(24), { overall: 3, criteria: {}, note: "" })))?.status).toBe(404);
  });
});

describe("stats", () => {
  it("includes registered providers even before any run", async () => {
    const s = await createTestApp().service.stats();
    expect(s.overall.total).toBe(0);
    expect(s.providers.map((p) => p.providerId).sort()).toEqual(["a", "b"]);
  });

  it("aggregates runs and ratings", async () => {
    const app = createTestApp();
    const { person, garment } = await uploadPair(app);
    const run = await app.service.createRun({ personImageId: person.id, garmentImageId: garment.id, category: "top", providerIds: ["a", "b"] });
    await app.flush();
    await app.service.rate(run.tryons[1].id, { overall: 5, criteria: { fit: 4 }, note: "" });
    const s = await app.service.stats();
    expect(s.overall).toMatchObject({ total: 2, completed: 2, rated: 1, totalCostUsd: 0.15 });
    expect(s.providers[0].providerId).toBe("b");
    expect(s.providers[0].avgOverall).toBe(5);
    expect(s.providers[0].avgCriteria.fit).toBe(4);
  });

  it("keeps stats for providers that are no longer registered", async () => {
    const app = createTestApp();
    const { person, garment } = await uploadPair(app);
    await app.repo.createTryOns([
      { batchId: "x", personImageId: person.id, garmentImageId: garment.id, category: "top", providerId: "old-model" },
    ]);
    const s = await app.service.stats();
    expect(s.providers.some((p) => p.providerId === "old-model")).toBe(true);
  });
});

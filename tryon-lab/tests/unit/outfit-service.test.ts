import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { AppError } from "@/lib/errors";
import { GeminiError } from "@/lib/outfit/gemini";
import { OutfitService } from "@/lib/outfit/outfit-service";
import { MemoryRepository } from "@/lib/repo/memory";
import { MemoryStorage } from "@/lib/storage/storage";
import { createTestApp, FakeGemini, makeImage, type TestApp } from "../helpers";

async function upload(app: TestApp, items = 3) {
  const person = await app.service.uploadImage(await makeImage(600, 800), "person");
  const garments = [];
  for (let i = 0; i < items; i++) {
    garments.push(await app.service.uploadImage(await makeImage(400, 400, "jpeg", { r: 20 * i, g: 100, b: 50 }), "garment"));
  }
  return { person, garments, body: { personImageId: person.id, itemImageIds: garments.map((g) => g.id) } };
}

async function runOne(app: TestApp, items = 3) {
  const { body } = await upload(app, items);
  const created = await app.outfits.create(body);
  await app.flush();
  return app.outfits.get(created.id);
}

async function code(p: Promise<unknown>) {
  const e = await p.then(
    () => null,
    (err) => err,
  );
  if (!e) return null;
  if (!(e instanceof AppError)) throw e;
  return { status: e.status, code: e.code };
}

describe("OutfitService.info / enabled", () => {
  it("is enabled with a gateway", () => {
    const app = createTestApp();
    expect(app.outfits.enabled).toBe(true);
    expect(app.outfits.info()).toEqual({
      enabled: true,
      textModel: "test-text",
      imageModel: "gemini-3.1-flash-image",
      maxItems: 8,
      estimatedCostUsd: 0.067,
      dressers: [{ id: "gemini:gemini-3.1-flash-image", label: "gemini-3.1-flash-image", costUsd: 0.067, free: false }],
    });
  });

  it("is disabled without a gateway", () => {
    const app = createTestApp({ gemini: null });
    expect(app.outfits.enabled).toBe(false);
    expect(app.outfits.info().enabled).toBe(false);
  });

  it("reports no price for an unknown model", () => {
    expect(createTestApp({ imageModel: "future-model" }).outfits.info().estimatedCostUsd).toBeNull();
  });
});

describe("OutfitService.create validation", () => {
  it("503 when disabled", async () => {
    const app = createTestApp({ gemini: null });
    const { body } = await upload(app, 1);
    expect(await code(app.outfits.create(body))).toEqual({ status: 503, code: "outfit_disabled" });
  });

  it.each([0, 9])("rejects %i items", async (n) => {
    const app = createTestApp();
    const { person } = await upload(app, 0);
    const ids = Array.from({ length: n }, (_, i) => i.toString(16).padStart(24, "0"));
    expect((await code(app.outfits.create({ personImageId: person.id, itemImageIds: ids })))?.code).toBe("item_count");
  });

  it("rejects duplicate items", async () => {
    const app = createTestApp();
    const { person, garments } = await upload(app, 1);
    expect((await code(app.outfits.create({ personImageId: person.id, itemImageIds: [garments[0].id, garments[0].id] })))?.code).toBe(
      "duplicate_item",
    );
  });

  it("rejects the person photo as an item", async () => {
    const app = createTestApp();
    const { person } = await upload(app, 0);
    expect((await code(app.outfits.create({ personImageId: person.id, itemImageIds: [person.id] })))?.code).toBe("wrong_image_kind");
  });

  it("rejects a garment as the person", async () => {
    const app = createTestApp();
    const { garments } = await upload(app, 2);
    expect((await code(app.outfits.create({ personImageId: garments[0].id, itemImageIds: [garments[1].id] })))?.code).toBe(
      "wrong_image_kind",
    );
  });

  it("rejects a person photo used as an item", async () => {
    const app = createTestApp();
    const { person } = await upload(app, 0);
    const other = await app.service.uploadImage(await makeImage(), "person");
    expect((await code(app.outfits.create({ personImageId: person.id, itemImageIds: [other.id] })))?.code).toBe("wrong_image_kind");
  });

  it("404 for missing images", async () => {
    const app = createTestApp();
    const { person } = await upload(app, 0);
    expect((await code(app.outfits.create({ personImageId: "c".repeat(24), itemImageIds: [person.id] })))?.status).toBe(404);
    expect((await code(app.outfits.create({ personImageId: person.id, itemImageIds: ["d".repeat(24)] })))?.status).toBe(404);
    expect((await code(app.outfits.create({ personImageId: "c".repeat(24), itemImageIds: ["d".repeat(24)] })))?.status).toBe(404);
  });

  it("creates nothing when validation fails", async () => {
    const app = createTestApp();
    await code(app.outfits.create({ personImageId: "c".repeat(24), itemImageIds: ["d".repeat(24)] }));
    expect(await app.outfits.list()).toHaveLength(0);
    expect(app.tasks).toHaveLength(0);
  });

  it("returns a pending outfit and schedules the run", async () => {
    const app = createTestApp();
    const { body } = await upload(app, 2);
    const o = await app.outfits.create(body);
    expect(o).toMatchObject({ status: "pending", stage: "queued", itemImageIds: body.itemImageIds });
    expect(app.tasks).toHaveLength(1);
    await app.flush();
  });
});

describe("OutfitService.run: happy path", () => {
  it("completes with items, image, advice, prompt, cost and duration", async () => {
    let t = 1000;
    const app = createTestApp({ now: () => (t += 100) });
    const o = await runOne(app, 3);
    expect(o.status).toBe("completed");
    expect(o.stage).toBe("done");
    expect(o.error).toBeNull();
    expect(o.dressError).toBeNull();
    expect(o.adviceError).toBeNull();
    expect(o.items?.map((i) => i.type)).toEqual(["top", "bottom", "shoes"]);
    expect(o.items?.map((i) => i.imageId)).toEqual(o.itemImageIds);
    expect(o.resultImageId).toMatch(/^[a-f0-9]{24}$/);
    expect(o.advice).toEqual({ score: 8, summary: "Yaxşı kombindir", good: ["Rənglər uyğundur"], improve: ["Kəmər əlavə edin"] });
    expect(o.prompt).toContain("SAME person");
    expect(o.imageModel).toBe("gemini-3.1-flash-image");
    expect(o.costUsd).toBe(0.067);
    expect(o.durationMs).toBeGreaterThan(0);
  });

  it("stores the generated image as a JPEG result", async () => {
    const app = createTestApp();
    const o = await runOne(app, 1);
    const img = await app.service.readImage(o.resultImageId!);
    expect(img.record.kind).toBe("result");
    expect((await sharp(img.buffer).metadata()).format).toBe("jpeg");
  });

  it("sends all item images to the analysis model with the text model", async () => {
    const app = createTestApp();
    await runOne(app, 4);
    const analysis = app.gemini.jsonCalls[0];
    expect(analysis.model).toBe("test-text");
    expect(analysis.images).toHaveLength(4);
    expect(analysis.text).toContain("4 images");
  });

  it("sends the person first, then items in layer order, to the image model", async () => {
    const app = createTestApp();
    const gemini = app.gemini;
    gemini.analyze = async () => ({
      items: [
        { type: "shoes", name: "a", description: "SHOES", color: "", isClothing: true },
        { type: "top", name: "b", description: "TOP", color: "", isClothing: true },
      ],
    });
    const { person, garments, body } = await upload(app, 2);
    await app.outfits.create(body);
    await app.flush();
    const call = gemini.imageCalls[0];
    expect(call.model).toBe("gemini-3.1-flash-image");
    expect(call.images).toHaveLength(3);
    const personBuf = (await app.service.readImage(person.id)).buffer;
    expect(call.images[0].buffer.equals(personBuf)).toBe(true);
    // top (2nd upload) must come before shoes (1st upload)
    expect(call.images[1].buffer.equals((await app.service.readImage(garments[1].id)).buffer)).toBe(true);
    expect(call.images[2].buffer.equals((await app.service.readImage(garments[0].id)).buffer)).toBe(true);
    expect(call.prompt).toContain("TOP (image 2)");
    expect(call.prompt).toContain("SHOES (image 3)");
  });

  it("gives the stylist only the item list, not images", async () => {
    const app = createTestApp();
    await runOne(app, 2);
    const advice = app.gemini.jsonCalls.find((c) => JSON.stringify(c.schema).includes('"score"'))!;
    expect(advice.images ?? []).toHaveLength(0);
    expect(JSON.parse(advice.text!).items).toHaveLength(2);
  });

  it("uses a collage when there are more items than the model takes", async () => {
    const app = createTestApp({ imageModel: "gemini-2.5-flash-image" });
    const o = await runOne(app, 4);
    const call = app.gemini.imageCalls[0];
    expect(call.images).toHaveLength(2);
    const meta = await sharp(call.images[1].buffer).metadata();
    expect(meta.width).toBeGreaterThan(meta.height!); // 3 columns × 2 rows
    expect(o.prompt).toContain("in the grid of image 2");
    expect(o.costUsd).toBe(0.039);
  });

  it("does not use a collage when the items fit", async () => {
    const app = createTestApp({ imageModel: "gemini-2.5-flash-image" });
    const o = await runOne(app, 2);
    expect(app.gemini.imageCalls[0].images).toHaveLength(3);
    expect(o.prompt).not.toContain("grid");
  });

  it("leaves non-clothing items out of the image request", async () => {
    const app = createTestApp();
    app.gemini.analyze = async () => ({
      items: [
        { type: "top", name: "Köynək", description: "shirt", color: "", isClothing: true },
        { type: "other", name: "Pişik", description: "a cat", color: "", isClothing: false },
      ],
    });
    const o = await runOne(app, 2);
    expect(app.gemini.imageCalls[0].images).toHaveLength(2);
    expect(o.prompt).not.toContain("a cat");
    expect(o.items?.[1].isClothing).toBe(false);
  });

  it("running the same outfit twice calls Gemini only once", async () => {
    const app = createTestApp();
    const { body } = await upload(app, 1);
    const o = await app.outfits.create(body);
    await app.flush();
    const again = await app.outfits.run(o.id);
    expect(again?.status).toBe("completed");
    expect(app.gemini.imageCalls).toHaveLength(1);
  });

  it("returns null for an unknown id", async () => {
    expect(await createTestApp().outfits.run("f".repeat(24))).toBeNull();
  });
});

describe("OutfitService.run: partial failures", () => {
  it("image model without billing: completed, with analysis and advice, dressError set, no cost", async () => {
    const app = createTestApp();
    app.gemini.dress = async () => {
      throw new GeminiError("Şəkil modeli üçün pulsuz limit yoxdur və ya bitib. Google AI Studio-da layihəyə ödəniş (billing) qoşulmalıdır.", "quota");
    };
    const o = await runOne(app, 2);
    expect(o.status).toBe("completed");
    expect(o.dressError).toMatch(/billing/);
    expect(o.resultImageId).toBeNull();
    expect(o.items).toHaveLength(2);
    expect(o.advice?.score).toBe(8);
    expect(o.costUsd).toBeNull();
  });

  it("advice failure: completed with image, adviceError set", async () => {
    const app = createTestApp();
    app.gemini.advise = async () => {
      throw new Error("limit");
    };
    const o = await runOne(app, 1);
    expect(o.status).toBe("completed");
    expect(o.resultImageId).not.toBeNull();
    expect(o.advice).toBeNull();
    expect(o.adviceError).toBe("limit");
  });

  it("malformed advice is reported, not crashing", async () => {
    const app = createTestApp();
    app.gemini.advise = async () => ({ nonsense: true });
    const o = await runOne(app, 1);
    expect(o.adviceError).toMatch(/məsləhəti/);
  });

  it("unreadable generated image goes to dressError", async () => {
    const app = createTestApp();
    app.gemini.dress = async () => Buffer.from("not an image");
    const o = await runOne(app, 1);
    expect(o.status).toBe("completed");
    expect(o.dressError).toBeTruthy();
  });

  it("only non-clothing items: dressError and adviceError, still completed", async () => {
    const app = createTestApp();
    app.gemini.analyze = async () => ({ items: [{ type: "other", name: "Telefon", description: "phone", color: "", isClothing: false }] });
    const o = await runOne(app, 1);
    expect(o.status).toBe("completed");
    expect(o.dressError).toMatch(/heç bir geyim/);
    expect(o.adviceError).toMatch(/heç bir geyim/);
    expect(app.gemini.imageCalls).toHaveLength(0);
  });
});

describe("OutfitService.run: fatal failures", () => {
  it("analysis error fails the outfit and skips the other steps", async () => {
    const app = createTestApp();
    app.gemini.analyze = async () => {
      throw new GeminiError("GEMINI_API_KEY yanlışdır.", "auth");
    };
    const o = await runOne(app, 2);
    expect(o.status).toBe("failed");
    expect(o.stage).toBe("done");
    expect(o.error).toMatch(/GEMINI_API_KEY/);
    expect(app.gemini.imageCalls).toHaveLength(0);
    expect(o.durationMs).not.toBeNull();
  });

  it("wrong number of recognized items fails with a clear message", async () => {
    const app = createTestApp();
    app.gemini.analyze = async () => ({ items: [{ type: "top", name: "a", description: "b", color: "", isClothing: true }] });
    const o = await runOne(app, 3);
    expect(o.status).toBe("failed");
    expect(o.error).toMatch(/3 əşyadan 1-ni/);
  });

  it("a missing image file fails the outfit", async () => {
    const app = createTestApp();
    const { person, body } = await upload(app, 1);
    await app.storage.remove(person.storageKey);
    const o = await app.outfits.create(body);
    await app.flush();
    expect((await app.outfits.get(o.id)).status).toBe("failed");
  });

  it("times out with a readable message", async () => {
    const app = createTestApp({ timeoutMs: 50 });
    app.gemini.dress = (args) =>
      new Promise((_r, reject) => args.signal?.addEventListener("abort", () => reject(args.signal?.reason)));
    const o = await runOne(app, 1);
    expect(o.status).toBe("failed");
    expect(o.error).toMatch(/Vaxt bitdi/);
  });

  it("truncates huge error messages", async () => {
    const app = createTestApp();
    app.gemini.analyze = async () => {
      throw new Error("z".repeat(5000));
    };
    const o = await runOne(app, 1);
    expect(o.error!.length).toBeLessThanOrEqual(1000);
  });

  it("fails when the gateway disappears (run without key)", async () => {
    const repo = new MemoryRepository();
    const storage = new MemoryStorage();
    const svc = new OutfitService({ repo, storage, gateway: null, textModel: "t", imageModel: "i", timeoutMs: 1000 });
    const o = await repo.createOutfit({ personImageId: "a".repeat(24), itemImageIds: ["b".repeat(24)] });
    const r = await svc.run(o.id);
    expect(r?.status).toBe("failed");
    expect(r?.error).toMatch(/GEMINI_API_KEY/);
  });
});

describe("OutfitService.get / list / failStaleRuns", () => {
  it("get: 404 for unknown", async () => {
    expect((await code(createTestApp().outfits.get("a".repeat(24))))?.status).toBe(404);
  });

  it("list: newest first", async () => {
    const app = createTestApp();
    const first = await runOne(app, 1);
    const second = await runOne(app, 1);
    expect((await app.outfits.list()).map((o) => o.id)).toEqual([second.id, first.id]);
  });

  it("failStaleRuns fails only old unfinished outfits", async () => {
    let now = Date.now();
    const app = createTestApp({ timeoutMs: 1000, now: () => now });
    const a = await app.repo.createOutfit({ personImageId: "a".repeat(24), itemImageIds: ["b".repeat(24)] });
    const b = await app.repo.createOutfit({ personImageId: "a".repeat(24), itemImageIds: ["b".repeat(24)] });
    await app.repo.updateOutfit(b.id, { status: "completed" });
    expect(await app.outfits.failStaleRuns()).toBe(0);
    now += 10_000;
    expect(await app.outfits.failStaleRuns()).toBe(1);
    expect((await app.outfits.get(a.id)).error).toMatch(/Yarımçıq/);
    expect((await app.outfits.get(b.id)).status).toBe("completed");
  });
});

describe("FakeGemini helper sanity", () => {
  it("routes by schema", async () => {
    const g = new FakeGemini();
    expect(await g.generateJson({ model: "m", instructions: "", schema: { properties: { score: {} } } })).toMatchObject({ score: 8 });
    expect(await g.generateJson({ model: "m", instructions: "", schema: {}, images: [] })).toEqual({ items: [] });
  });
});

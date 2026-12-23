import { beforeEach, describe, expect, it } from "vitest";
import type { Rating } from "@/lib/domain";
import type { NewImage, NewTryOn, Repository } from "@/lib/repo/types";

const image = (kind: NewImage["kind"] = "person"): NewImage => ({
  kind,
  storageKey: "0b9c2c8e-6d2f-4c9a-9a3e-1f2b3c4d5e6f.jpg",
  mimeType: "image/jpeg",
  width: 600,
  height: 800,
  sizeBytes: 12345,
  sha256: "a".repeat(64),
});

const tryon = (over: Partial<NewTryOn> = {}): NewTryOn => ({
  batchId: "batch-1",
  personImageId: "a".repeat(24),
  garmentImageId: "b".repeat(24),
  category: "top",
  providerId: "mock",
  ...over,
});

const rating = (overall = 4): Rating => ({
  overall,
  criteria: { garment: 5, fit: 3 },
  note: "yaxşı",
  ratedAt: new Date("2026-12-08T10:00:00Z"),
});

/** Behaviour every Repository implementation must have. Run for memory always, Mongo when available. */
export function repositoryContract(name: string, make: () => Promise<Repository>) {
  describe(`${name} (Repository contract)`, () => {
    let repo: Repository;
    beforeEach(async () => {
      repo = await make();
    });

    describe("images", () => {
      it("creates and returns an image with id and createdAt", async () => {
        const created = await repo.createImage(image());
        expect(created.id).toMatch(/^[a-f0-9]{24}$/);
        expect(created.createdAt).toBeInstanceOf(Date);
        expect(created).toMatchObject(image());
      });

      it("reads an image back", async () => {
        const created = await repo.createImage(image("garment"));
        expect(await repo.getImage(created.id)).toEqual(created);
      });

      it.each(["nope", "", "z".repeat(24), "c".repeat(24)])("returns null for unknown/invalid id %j", async (id) => {
        expect(await repo.getImage(id)).toBeNull();
      });

      it("gives each image a unique id", async () => {
        const ids = await Promise.all(Array.from({ length: 10 }, () => repo.createImage(image()).then((i) => i.id)));
        expect(new Set(ids).size).toBe(10);
      });

      it("returned objects are copies", async () => {
        const created = await repo.createImage(image());
        created.width = 1;
        expect((await repo.getImage(created.id))?.width).toBe(600);
      });
    });

    describe("try-ons", () => {
      it("creates pending records with empty result fields", async () => {
        const [t] = await repo.createTryOns([tryon()]);
        expect(t).toMatchObject({
          ...tryon(),
          status: "pending",
          resultImageId: null,
          error: null,
          durationMs: null,
          costUsd: null,
          rating: null,
        });
        expect(t.id).toMatch(/^[a-f0-9]{24}$/);
        expect(t.createdAt).toBeInstanceOf(Date);
        expect(t.updatedAt).toBeInstanceOf(Date);
      });

      it("creates several at once, preserving order", async () => {
        const list = await repo.createTryOns([tryon({ providerId: "a" }), tryon({ providerId: "b" }), tryon({ providerId: "c" })]);
        expect(list.map((t) => t.providerId)).toEqual(["a", "b", "c"]);
      });

      it("creating an empty list returns an empty list", async () => {
        expect(await repo.createTryOns([])).toEqual([]);
      });

      it("gets one by id", async () => {
        const [t] = await repo.createTryOns([tryon()]);
        expect(await repo.getTryOn(t.id)).toEqual(t);
      });

      it("returns null for an unknown id", async () => {
        expect(await repo.getTryOn("c".repeat(24))).toBeNull();
        expect(await repo.getTryOn("bad")).toBeNull();
      });

      it("getTryOns keeps the requested order and skips unknown ids", async () => {
        const [a, b, c] = await repo.createTryOns([tryon(), tryon(), tryon()]);
        const got = await repo.getTryOns([c.id, "f".repeat(24), a.id, "bad", b.id]);
        expect(got.map((t) => t.id)).toEqual([c.id, a.id, b.id]);
      });

      it("getTryOns of nothing is empty", async () => {
        expect(await repo.getTryOns([])).toEqual([]);
      });
    });

    describe("listTryOns", () => {
      it("lists newest first", async () => {
        const [first] = await repo.createTryOns([tryon({ providerId: "first" })]);
        await new Promise((r) => setTimeout(r, 5));
        const [second] = await repo.createTryOns([tryon({ providerId: "second" })]);
        const list = await repo.listTryOns();
        expect(list.map((t) => t.id)).toEqual([second.id, first.id]);
      });

      it("filters by provider", async () => {
        await repo.createTryOns([tryon({ providerId: "a" }), tryon({ providerId: "b" }), tryon({ providerId: "a" })]);
        expect((await repo.listTryOns({ providerId: "a" })).every((t) => t.providerId === "a")).toBe(true);
        expect(await repo.listTryOns({ providerId: "a" })).toHaveLength(2);
      });

      it("filters by batch", async () => {
        await repo.createTryOns([tryon({ batchId: "x" }), tryon({ batchId: "y" })]);
        expect(await repo.listTryOns({ batchId: "y" })).toHaveLength(1);
      });

      it("filters by status", async () => {
        const [a] = await repo.createTryOns([tryon(), tryon()]);
        await repo.updateTryOn(a.id, { status: "processing" });
        expect(await repo.listTryOns({ status: "processing" })).toHaveLength(1);
        expect(await repo.listTryOns({ status: "pending" })).toHaveLength(1);
      });

      it("filters by rated", async () => {
        const [a] = await repo.createTryOns([tryon(), tryon(), tryon()]);
        await repo.setRating(a.id, rating());
        expect(await repo.listTryOns({ rated: true })).toHaveLength(1);
        expect(await repo.listTryOns({ rated: false })).toHaveLength(2);
      });

      it("applies the limit", async () => {
        await repo.createTryOns(Array.from({ length: 5 }, () => tryon()));
        expect(await repo.listTryOns({ limit: 3 })).toHaveLength(3);
      });

      it("combines filters", async () => {
        await repo.createTryOns([
          tryon({ providerId: "a", batchId: "1" }),
          tryon({ providerId: "a", batchId: "2" }),
          tryon({ providerId: "b", batchId: "1" }),
        ]);
        expect(await repo.listTryOns({ providerId: "a", batchId: "1" })).toHaveLength(1);
      });
    });

    describe("updateTryOn", () => {
      it("applies a patch and bumps updatedAt", async () => {
        const [t] = await repo.createTryOns([tryon()]);
        await new Promise((r) => setTimeout(r, 5));
        const u = await repo.updateTryOn(t.id, { status: "processing" });
        expect(u?.status).toBe("processing");
        expect(u!.updatedAt.getTime()).toBeGreaterThan(t.updatedAt.getTime());
        expect(u!.createdAt.getTime()).toBe(t.createdAt.getTime());
      });

      it("only updates when the expected status matches", async () => {
        const [t] = await repo.createTryOns([tryon()]);
        expect(await repo.updateTryOn(t.id, { status: "completed" }, "processing")).toBeNull();
        expect((await repo.getTryOn(t.id))?.status).toBe("pending");
        expect((await repo.updateTryOn(t.id, { status: "processing" }, "pending"))?.status).toBe("processing");
      });

      it("only one of two concurrent claims wins", async () => {
        const [t] = await repo.createTryOns([tryon()]);
        const results = await Promise.all([
          repo.updateTryOn(t.id, { status: "processing" }, "pending"),
          repo.updateTryOn(t.id, { status: "processing" }, "pending"),
        ]);
        expect(results.filter(Boolean)).toHaveLength(1);
      });

      it("stores result fields", async () => {
        const [t] = await repo.createTryOns([tryon()]);
        const u = await repo.updateTryOn(t.id, {
          status: "completed",
          resultImageId: "d".repeat(24),
          durationMs: 4200,
          costUsd: 0.075,
        });
        expect(u).toMatchObject({ status: "completed", resultImageId: "d".repeat(24), durationMs: 4200, costUsd: 0.075 });
      });

      it("returns null for unknown ids", async () => {
        expect(await repo.updateTryOn("e".repeat(24), { status: "failed" })).toBeNull();
        expect(await repo.updateTryOn("bad", { status: "failed" })).toBeNull();
      });
    });

    describe("setRating", () => {
      it("stores and replaces a rating", async () => {
        const [t] = await repo.createTryOns([tryon()]);
        expect((await repo.setRating(t.id, rating(2)))?.rating).toEqual(rating(2));
        expect((await repo.setRating(t.id, rating(5)))?.rating?.overall).toBe(5);
        expect((await repo.getTryOn(t.id))?.rating?.overall).toBe(5);
      });

      it("keeps criteria and note", async () => {
        const [t] = await repo.createTryOns([tryon()]);
        const r = await repo.setRating(t.id, { ...rating(), criteria: { identity: 1, background: 5 }, note: "Əla" });
        expect(r?.rating?.criteria).toEqual({ identity: 1, background: 5 });
        expect(r?.rating?.note).toBe("Əla");
      });

      it("returns null for an unknown id", async () => {
        expect(await repo.setRating("e".repeat(24), rating())).toBeNull();
      });
    });

    describe("outfits", () => {
      const newOutfit = (n = 2) => ({
        personImageId: "a".repeat(24),
        itemImageIds: Array.from({ length: n }, (_, i) => i.toString(16).padStart(24, "0")),
      });

      it("creates a pending, queued outfit with empty results", async () => {
        const o = await repo.createOutfit(newOutfit(3));
        expect(o).toMatchObject({
          ...newOutfit(3),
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
        });
        expect(o.id).toMatch(/^[a-f0-9]{24}$/);
        expect(o.createdAt).toBeInstanceOf(Date);
      });

      it("reads an outfit back", async () => {
        const o = await repo.createOutfit(newOutfit());
        expect(await repo.getOutfit(o.id)).toEqual(o);
      });

      it("returns null for unknown or invalid ids", async () => {
        expect(await repo.getOutfit("c".repeat(24))).toBeNull();
        expect(await repo.getOutfit("bad")).toBeNull();
        expect(await repo.updateOutfit("c".repeat(24), { stage: "done" })).toBeNull();
        expect(await repo.updateOutfit("bad", { stage: "done" })).toBeNull();
      });

      it("stores analysis, advice and results", async () => {
        const o = await repo.createOutfit(newOutfit(1));
        const items = [
          { imageId: o.itemImageIds[0], type: "shoes" as const, name: "Ayaqqabı", description: "black shoes", color: "qara", isClothing: true },
        ];
        const advice = { score: 7, summary: "ok", good: ["a"], improve: ["b", "c"] };
        const u = await repo.updateOutfit(o.id, {
          items,
          advice,
          prompt: "p",
          imageModel: "m",
          resultImageId: "d".repeat(24),
          dressError: null,
          adviceError: null,
          costUsd: 0.067,
          durationMs: 12000,
          stage: "done",
          status: "completed",
        });
        expect(u).toMatchObject({ items, advice, prompt: "p", imageModel: "m", resultImageId: "d".repeat(24), costUsd: 0.067, status: "completed" });
        expect(await repo.getOutfit(o.id)).toEqual(u);
      });

      it("partial errors are stored separately", async () => {
        const o = await repo.createOutfit(newOutfit());
        const u = await repo.updateOutfit(o.id, { dressError: "billing yoxdur", adviceError: "limit" });
        expect(u?.dressError).toBe("billing yoxdur");
        expect(u?.adviceError).toBe("limit");
        expect(u?.error).toBeNull();
      });

      it("conditional update only when the status matches", async () => {
        const o = await repo.createOutfit(newOutfit());
        expect(await repo.updateOutfit(o.id, { status: "completed" }, "processing")).toBeNull();
        expect((await repo.updateOutfit(o.id, { status: "processing" }, "pending"))?.status).toBe("processing");
      });

      it("only one of two concurrent claims wins", async () => {
        const o = await repo.createOutfit(newOutfit());
        const res = await Promise.all([
          repo.updateOutfit(o.id, { status: "processing" }, "pending"),
          repo.updateOutfit(o.id, { status: "processing" }, "pending"),
        ]);
        expect(res.filter(Boolean)).toHaveLength(1);
      });

      it("lists newest first with a limit and status filter", async () => {
        const a = await repo.createOutfit(newOutfit());
        await new Promise((r) => setTimeout(r, 5));
        const b = await repo.createOutfit(newOutfit());
        await repo.updateOutfit(a.id, { status: "failed" });
        expect((await repo.listOutfits()).map((o) => o.id)).toEqual([b.id, a.id]);
        expect(await repo.listOutfits(1)).toHaveLength(1);
        expect((await repo.listOutfits(10, "failed")).map((o) => o.id)).toEqual([a.id]);
      });

      it("returned outfits are copies", async () => {
        const o = await repo.createOutfit(newOutfit());
        o.itemImageIds.push("x");
        expect((await repo.getOutfit(o.id))?.itemImageIds).toHaveLength(2);
      });
    });
  });
}

import { describe, expect, it } from "vitest";
import { MemoryRepository, newId } from "@/lib/repo/memory";
import { isValidId } from "@/lib/repo/types";
import { repositoryContract } from "../repo-contract";

repositoryContract("MemoryRepository", async () => new MemoryRepository());

describe("MemoryRepository specifics", () => {
  it("newId returns 24 hex chars", () => {
    for (let i = 0; i < 50; i++) expect(newId()).toMatch(/^[a-f0-9]{24}$/);
  });

  it("timestamps are strictly increasing even with a frozen clock", async () => {
    const frozen = new Date("2026-01-01T00:00:00Z");
    const repo = new MemoryRepository(() => frozen);
    const list = await repo.createTryOns(
      Array.from({ length: 5 }, () => ({
        batchId: "b",
        personImageId: "a".repeat(24),
        garmentImageId: "b".repeat(24),
        category: "top" as const,
        providerId: "p",
      })),
    );
    const times = list.map((t) => t.createdAt.getTime());
    for (let i = 1; i < times.length; i++) expect(times[i]).toBeGreaterThan(times[i - 1]);
  });

  it("uses the injected clock", async () => {
    const repo = new MemoryRepository(() => new Date("2030-05-05T00:00:00Z"));
    const img = await repo.createImage({
      kind: "person",
      storageKey: "k",
      mimeType: "image/jpeg",
      width: 1,
      height: 1,
      sizeBytes: 1,
      sha256: "a".repeat(64),
    });
    expect(img.createdAt.getUTCFullYear()).toBe(2030);
  });
});

describe("isValidId", () => {
  it.each([
    ["a".repeat(24), true],
    ["0123456789abcdef01234567", true],
    ["A".repeat(24), false],
    ["a".repeat(23), false],
    ["a".repeat(25), false],
    [null, false],
    [undefined, false],
    [123, false],
    [{}, false],
  ])("%j → %s", (v, e) => expect(isValidId(v)).toBe(e));
});

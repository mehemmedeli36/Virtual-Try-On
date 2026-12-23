import { describe, expect, it } from "vitest";
import type { Criterion, Rating, TryOnRecord, TryOnStatus } from "@/lib/domain";
import { average, computeOverall, computeProviderStats, computeStats, median, round } from "@/lib/services/stats";

let n = 0;
function rec(partial: Partial<TryOnRecord> & { providerId: string }): TryOnRecord {
  n++;
  const now = new Date(2026, 0, 1, 0, 0, n);
  return {
    id: n.toString(16).padStart(24, "0"),
    batchId: "b",
    personImageId: "p".padStart(24, "0"),
    garmentImageId: "g".padStart(24, "0"),
    category: "top",
    status: "completed",
    resultImageId: null,
    error: null,
    durationMs: null,
    costUsd: null,
    rating: null,
    createdAt: now,
    updatedAt: now,
    ...partial,
  };
}

function rating(overall: number, criteria: Partial<Record<Criterion, number>> = {}): Rating {
  return { overall, criteria, note: "", ratedAt: new Date() };
}

describe("average / median / round", () => {
  it("average of empty is null", () => expect(average([])).toBeNull());
  it("average", () => expect(average([1, 2, 3, 4])).toBe(2.5));
  it("median of empty is null", () => expect(median([])).toBeNull());
  it("median odd", () => expect(median([5, 1, 3])).toBe(3));
  it("median even", () => expect(median([4, 1, 3, 2])).toBe(2.5));
  it("median does not mutate input", () => {
    const v = [3, 1, 2];
    median(v);
    expect(v).toEqual([3, 1, 2]);
  });
  it.each([
    [null, 2, null],
    [1.005, 2, 1],
    [1.236, 2, 1.24],
    [2 / 3, 4, 0.6667],
    [5, 0, 5],
  ])("round(%s, %s) = %s", (v, d, e) => expect(round(v as number | null, d)).toBe(e));
});

describe("computeProviderStats", () => {
  it("returns zeros/nulls for a provider with no runs", () => {
    const s = computeProviderStats("x", [rec({ providerId: "other" })]);
    expect(s).toMatchObject({
      providerId: "x",
      total: 0,
      completed: 0,
      failed: 0,
      inProgress: 0,
      successRate: null,
      avgDurationMs: null,
      medianDurationMs: null,
      totalCostUsd: 0,
      rated: 0,
      avgOverall: null,
    });
    for (const v of Object.values(s.avgCriteria)) expect(v).toBeNull();
  });

  it("counts statuses", () => {
    const statuses: TryOnStatus[] = ["completed", "completed", "failed", "pending", "processing"];
    const s = computeProviderStats("a", statuses.map((status) => rec({ providerId: "a", status })));
    expect([s.total, s.completed, s.failed, s.inProgress]).toEqual([5, 2, 1, 2]);
  });

  it("success rate ignores unfinished runs", () => {
    const s = computeProviderStats("a", [
      rec({ providerId: "a", status: "completed" }),
      rec({ providerId: "a", status: "failed" }),
      rec({ providerId: "a", status: "failed" }),
      rec({ providerId: "a", status: "pending" }),
    ]);
    expect(s.successRate).toBe(0.3333);
  });

  it("success rate is 1 when all succeed", () => {
    const s = computeProviderStats("a", [rec({ providerId: "a" }), rec({ providerId: "a" })]);
    expect(s.successRate).toBe(1);
  });

  it("success rate is 0 when all fail", () => {
    const s = computeProviderStats("a", [rec({ providerId: "a", status: "failed" })]);
    expect(s.successRate).toBe(0);
  });

  it("durations only use completed runs", () => {
    const s = computeProviderStats("a", [
      rec({ providerId: "a", durationMs: 1000 }),
      rec({ providerId: "a", durationMs: 3000 }),
      rec({ providerId: "a", durationMs: 10000 }),
      rec({ providerId: "a", status: "failed", durationMs: 999_999 }),
    ]);
    expect(s.avgDurationMs).toBe(4667);
    expect(s.medianDurationMs).toBe(3000);
  });

  it("skips completed runs without a duration", () => {
    const s = computeProviderStats("a", [rec({ providerId: "a", durationMs: 2000 }), rec({ providerId: "a", durationMs: null })]);
    expect(s.avgDurationMs).toBe(2000);
  });

  it("sums cost including failed runs that cost money", () => {
    const s = computeProviderStats("a", [
      rec({ providerId: "a", costUsd: 0.075 }),
      rec({ providerId: "a", costUsd: 0.075 }),
      rec({ providerId: "a", costUsd: 0.075 }),
      rec({ providerId: "a", status: "failed", costUsd: null }),
    ]);
    expect(s.totalCostUsd).toBe(0.225);
  });

  it("averages overall ratings only over rated runs", () => {
    const s = computeProviderStats("a", [
      rec({ providerId: "a", rating: rating(5) }),
      rec({ providerId: "a", rating: rating(2) }),
      rec({ providerId: "a" }),
    ]);
    expect(s.rated).toBe(2);
    expect(s.avgOverall).toBe(3.5);
  });

  it("averages each criterion over the runs that scored it", () => {
    const s = computeProviderStats("a", [
      rec({ providerId: "a", rating: rating(4, { garment: 5, fit: 2 }) }),
      rec({ providerId: "a", rating: rating(3, { garment: 4 }) }),
      rec({ providerId: "a", rating: rating(3) }),
    ]);
    expect(s.avgCriteria.garment).toBe(4.5);
    expect(s.avgCriteria.fit).toBe(2);
    expect(s.avgCriteria.identity).toBeNull();
    expect(s.avgCriteria.artifacts).toBeNull();
    expect(s.avgCriteria.background).toBeNull();
  });

  it("rounds averages to 2 decimals", () => {
    const s = computeProviderStats("a", [
      rec({ providerId: "a", rating: rating(5) }),
      rec({ providerId: "a", rating: rating(4) }),
      rec({ providerId: "a", rating: rating(4) }),
    ]);
    expect(s.avgOverall).toBe(4.33);
  });
});

describe("computeStats", () => {
  const records = [
    rec({ providerId: "low", rating: rating(2) }),
    rec({ providerId: "high", rating: rating(5) }),
    rec({ providerId: "mid", rating: rating(3) }),
    rec({ providerId: "unrated" }),
    rec({ providerId: "unrated" }),
    rec({ providerId: "unrated-small" }),
  ];

  it("orders by average rating, unrated last", () => {
    expect(computeStats(records).map((s) => s.providerId)).toEqual(["high", "mid", "low", "unrated", "unrated-small"]);
  });

  it("orders unrated providers by run count", () => {
    const s = computeStats([rec({ providerId: "x" }), rec({ providerId: "y" }), rec({ providerId: "y" })]);
    expect(s.map((p) => p.providerId)).toEqual(["y", "x"]);
  });

  it("breaks rating ties by id", () => {
    const s = computeStats([rec({ providerId: "b", rating: rating(4) }), rec({ providerId: "a", rating: rating(4) })]);
    expect(s.map((p) => p.providerId)).toEqual(["a", "b"]);
  });

  it("includes requested providers even with no runs", () => {
    const s = computeStats([], ["mock", "fal"]);
    expect(s.map((p) => p.providerId).sort()).toEqual(["fal", "mock"]);
    expect(s.every((p) => p.total === 0)).toBe(true);
  });

  it("returns empty for no data", () => {
    expect(computeStats([])).toEqual([]);
  });
});

describe("computeOverall", () => {
  it("counts everything", () => {
    const o = computeOverall([
      rec({ providerId: "a", costUsd: 0.1, rating: rating(3) }),
      rec({ providerId: "b", costUsd: 0.2 }),
      rec({ providerId: "b", status: "failed" }),
      rec({ providerId: "b", status: "processing" }),
    ]);
    expect(o).toEqual({ total: 4, completed: 2, failed: 1, rated: 1, totalCostUsd: 0.3 });
  });

  it("handles empty input", () => {
    expect(computeOverall([])).toEqual({ total: 0, completed: 0, failed: 0, rated: 0, totalCostUsd: 0 });
  });
});

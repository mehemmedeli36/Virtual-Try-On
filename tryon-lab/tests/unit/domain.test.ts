import { describe, expect, it } from "vitest";
import {
  CATEGORIES,
  CATEGORY_LABELS,
  CRITERIA,
  CRITERIA_LABELS,
  IMAGE_KINDS,
  STATUS_TRANSITIONS,
  TRYON_STATUSES,
  canTransition,
  isFinalStatus,
  type TryOnStatus,
} from "@/lib/domain";

describe("domain constants", () => {
  it("has the three categories", () => {
    expect(CATEGORIES).toEqual(["top", "bottom", "full"]);
  });

  it.each(CATEGORIES)("has an Azerbaijani label for category %s", (c) => {
    expect(CATEGORY_LABELS[c]).toBeTruthy();
  });

  it.each(CRITERIA)("has a label for criterion %s", (c) => {
    expect(CRITERIA_LABELS[c].length).toBeGreaterThan(3);
  });

  it("has five criteria", () => {
    expect(CRITERIA).toHaveLength(5);
  });

  it("has person, garment and result image kinds", () => {
    expect(IMAGE_KINDS).toEqual(["person", "garment", "result"]);
  });

  it("defines transitions for every status", () => {
    for (const s of TRYON_STATUSES) expect(STATUS_TRANSITIONS[s]).toBeDefined();
  });
});

describe("canTransition", () => {
  const allowed: Array<[TryOnStatus, TryOnStatus]> = [
    ["pending", "processing"],
    ["pending", "failed"],
    ["processing", "completed"],
    ["processing", "failed"],
  ];
  const all = TRYON_STATUSES.flatMap((from) => TRYON_STATUSES.map((to) => [from, to] as [TryOnStatus, TryOnStatus]));
  const forbidden = all.filter(([f, t]) => !allowed.some(([af, at]) => af === f && at === t));

  it.each(allowed)("allows %s → %s", (from, to) => {
    expect(canTransition(from, to)).toBe(true);
  });

  it.each(forbidden)("forbids %s → %s", (from, to) => {
    expect(canTransition(from, to)).toBe(false);
  });

  it("final statuses have no way out", () => {
    expect(STATUS_TRANSITIONS.completed).toHaveLength(0);
    expect(STATUS_TRANSITIONS.failed).toHaveLength(0);
  });
});

describe("isFinalStatus", () => {
  it.each([
    ["pending", false],
    ["processing", false],
    ["completed", true],
    ["failed", true],
  ] as const)("%s → %s", (status, expected) => {
    expect(isFinalStatus(status)).toBe(expected);
  });
});

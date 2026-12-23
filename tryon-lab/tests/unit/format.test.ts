import { describe, expect, it } from "vitest";
import { formatDuration, formatPercent, formatScore, formatUsd, STATUS_LABELS, sumCost } from "@/lib/format";
import { TRYON_STATUSES } from "@/lib/domain";

describe("formatDuration", () => {
  it.each([
    [null, "—"],
    [undefined, "—"],
    [-1, "—"],
    [Number.NaN, "—"],
    [Number.POSITIVE_INFINITY, "—"],
    [0, "0 ms"],
    [450, "450 ms"],
    [999, "999 ms"],
    [1000, "1.0 san."],
    [12_345, "12.3 san."],
    [59_900, "59.9 san."],
    [60_000, "1 dəq. 0 san."],
    [95_000, "1 dəq. 35 san."],
    [119_600, "2 dəq."],
    [600_000, "10 dəq. 0 san."],
  ])("%s → %s", (input, expected) => {
    expect(formatDuration(input as number | null | undefined)).toBe(expected);
  });
});

describe("formatUsd", () => {
  it.each([
    [null, "—"],
    [undefined, "—"],
    [Number.NaN, "—"],
    [0, "$0"],
    [0.001, "$0.0010"],
    [0.0075, "$0.0075"],
    [0.04, "$0.040"],
    [0.075, "$0.075"],
    [0.5, "$0.500"],
    [1, "$1.00"],
    [12.345, "$12.35"],
  ])("%s → %s", (input, expected) => {
    expect(formatUsd(input as number | null | undefined)).toBe(expected);
  });
});

describe("formatPercent", () => {
  it.each([
    [null, "—"],
    [0, "0%"],
    [0.5, "50%"],
    [0.666, "67%"],
    [1, "100%"],
  ])("%s → %s", (input, expected) => {
    expect(formatPercent(input as number | null)).toBe(expected);
  });
});

describe("formatScore", () => {
  it.each([
    [null, "—"],
    [undefined, "—"],
    [3, "3.0"],
    [4.25, "4.3"],
    [1.04, "1.0"],
  ])("%s → %s", (input, expected) => {
    expect(formatScore(input as number | null | undefined)).toBe(expected);
  });
});

describe("sumCost", () => {
  it("sums without floating point noise", () => {
    expect(sumCost([0.1, 0.2])).toBe(0.3);
    expect(sumCost([0.075, 0.05, 0.1, 0.04])).toBe(0.265);
  });
  it("returns 0 for empty", () => expect(sumCost([])).toBe(0));
});

describe("STATUS_LABELS", () => {
  it.each(TRYON_STATUSES)("has a label for %s", (s) => {
    expect(STATUS_LABELS[s]).toBeTruthy();
  });
});

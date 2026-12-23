import { CRITERIA, type Criterion, type TryOnRecord } from "../domain";

export interface ProviderStats {
  providerId: string;
  total: number;
  completed: number;
  failed: number;
  inProgress: number;
  /** completed / (completed + failed), null if nothing finished yet. */
  successRate: number | null;
  avgDurationMs: number | null;
  medianDurationMs: number | null;
  totalCostUsd: number;
  rated: number;
  avgOverall: number | null;
  avgCriteria: Record<Criterion, number | null>;
}

export function average(values: number[]): number | null {
  if (values.length === 0) return null;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

export function round(value: number | null, digits = 2): number | null {
  if (value === null) return null;
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

export function computeProviderStats(providerId: string, records: TryOnRecord[]): ProviderStats {
  const mine = records.filter((r) => r.providerId === providerId);
  const completed = mine.filter((r) => r.status === "completed");
  const failed = mine.filter((r) => r.status === "failed");
  const finished = completed.length + failed.length;
  const durations = completed.map((r) => r.durationMs).filter((d): d is number => typeof d === "number");
  const rated = mine.filter((r) => r.rating !== null);

  const avgCriteria = Object.fromEntries(
    CRITERIA.map((c) => [
      c,
      round(average(rated.map((r) => r.rating!.criteria[c]).filter((v): v is number => typeof v === "number"))),
    ]),
  ) as Record<Criterion, number | null>;

  return {
    providerId,
    total: mine.length,
    completed: completed.length,
    failed: failed.length,
    inProgress: mine.length - finished,
    successRate: finished === 0 ? null : round(completed.length / finished, 4),
    avgDurationMs: durations.length ? Math.round(average(durations)!) : null,
    medianDurationMs: durations.length ? Math.round(median(durations)!) : null,
    totalCostUsd: round(mine.reduce((sum, r) => sum + (r.costUsd ?? 0), 0), 4) ?? 0,
    rated: rated.length,
    avgOverall: round(average(rated.map((r) => r.rating!.overall))),
    avgCriteria,
  };
}

/** Stats per provider, best average rating first; unrated providers last. */
export function computeStats(records: TryOnRecord[], providerIds?: string[]): ProviderStats[] {
  const ids = providerIds ?? [...new Set(records.map((r) => r.providerId))];
  const stats = ids.map((id) => computeProviderStats(id, records));
  return stats.sort((a, b) => {
    if (a.avgOverall === null && b.avgOverall === null) return b.total - a.total || a.providerId.localeCompare(b.providerId);
    if (a.avgOverall === null) return 1;
    if (b.avgOverall === null) return -1;
    return b.avgOverall - a.avgOverall || a.providerId.localeCompare(b.providerId);
  });
}

export interface OverallStats {
  total: number;
  completed: number;
  failed: number;
  rated: number;
  totalCostUsd: number;
}

export function computeOverall(records: TryOnRecord[]): OverallStats {
  return {
    total: records.length,
    completed: records.filter((r) => r.status === "completed").length,
    failed: records.filter((r) => r.status === "failed").length,
    rated: records.filter((r) => r.rating !== null).length,
    totalCostUsd: round(records.reduce((s, r) => s + (r.costUsd ?? 0), 0), 4) ?? 0,
  };
}

"use client";

import type { Category, Criterion } from "@/lib/domain";
import type { ProviderInfo } from "@/lib/providers/types";
import type { ProviderStats, OverallStats } from "@/lib/services/stats";
import type { OutfitDto, TryOnDto } from "@/server/handlers";

export type { OutfitDto, TryOnDto };

export interface OutfitInfo {
  enabled: boolean;
  textModel: string | null;
  imageModel: string | null;
  maxItems: number;
  estimatedCostUsd: number | null;
  dressers?: Array<{ id: string; label: string; costUsd: number | null; free: boolean }>;
}
export type ProviderStatsDto = ProviderStats & { providerLabel: string };

export interface UploadedImage {
  id: string;
  url: string;
  width: number;
  height: number;
}

async function parse<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((body as { error?: string }).error ?? `HTTP ${res.status}`);
  return body as T;
}

export async function fetchProviders(): Promise<ProviderInfo[]> {
  return (await parse<{ providers: ProviderInfo[] }>(await fetch("/api/providers"))).providers;
}

export async function uploadImage(file: File, kind: "person" | "garment"): Promise<UploadedImage> {
  const form = new FormData();
  form.append("kind", kind);
  form.append("file", file);
  return parse<UploadedImage>(await fetch("/api/images", { method: "POST", body: form }));
}

export async function startTryOns(body: {
  personImageId: string;
  garmentImageId: string;
  category: Category;
  providerIds: string[];
}): Promise<{ batchId: string; tryons: TryOnDto[] }> {
  return parse(
    await fetch("/api/tryons", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

export async function fetchTryOnsByIds(ids: string[]): Promise<TryOnDto[]> {
  if (ids.length === 0) return [];
  return (await parse<{ tryons: TryOnDto[] }>(await fetch(`/api/tryons?ids=${ids.join(",")}`))).tryons;
}

export async function fetchTryOns(params: { providerId?: string; limit?: number } = {}): Promise<TryOnDto[]> {
  const q = new URLSearchParams();
  if (params.providerId) q.set("providerId", params.providerId);
  q.set("limit", String(params.limit ?? 200));
  return (await parse<{ tryons: TryOnDto[] }>(await fetch(`/api/tryons?${q}`))).tryons;
}

export async function saveRating(
  id: string,
  rating: { overall: number; criteria: Partial<Record<Criterion, number>>; note: string },
): Promise<TryOnDto> {
  return (
    await parse<{ tryon: TryOnDto }>(
      await fetch(`/api/tryons/${id}/rating`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(rating),
      }),
    )
  ).tryon;
}

export async function fetchStats(): Promise<{ overall: OverallStats; providers: ProviderStatsDto[] }> {
  return parse(await fetch("/api/stats"));
}

export async function fetchOutfitInfo(): Promise<OutfitInfo> {
  return parse<OutfitInfo>(await fetch("/api/outfits/info"));
}

export async function startOutfit(body: { personImageId: string; itemImageIds: string[] }): Promise<OutfitDto> {
  return (
    await parse<{ outfit: OutfitDto }>(
      await fetch("/api/outfits", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
    )
  ).outfit;
}

export async function fetchOutfit(id: string): Promise<OutfitDto> {
  return (await parse<{ outfit: OutfitDto }>(await fetch(`/api/outfits/${id}`))).outfit;
}

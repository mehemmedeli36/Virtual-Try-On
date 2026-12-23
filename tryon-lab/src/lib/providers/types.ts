import type { Category } from "../domain";

export interface InputImage {
  buffer: Buffer;
  mimeType: string;
}

export interface TryOnInput {
  person: InputImage;
  garment: InputImage;
  category: Category;
  signal?: AbortSignal;
}

export interface TryOnOutput {
  image: Buffer;
  /** Actual cost if the provider reports it, otherwise the estimate. */
  costUsd: number | null;
}

export interface ProviderInfo {
  id: string;
  label: string;
  description: string;
  supportedCategories: readonly Category[];
  /** Rough cost per run, shown in the UI before the user clicks "Sına". */
  estimatedCostUsd: number;
  /** True for the free fake provider. */
  isMock: boolean;
}

export interface TryOnProvider extends ProviderInfo {
  run(input: TryOnInput): Promise<TryOnOutput>;
}

export function toProviderInfo(p: TryOnProvider): ProviderInfo {
  return {
    id: p.id,
    label: p.label,
    description: p.description,
    supportedCategories: [...p.supportedCategories],
    estimatedCostUsd: p.estimatedCostUsd,
    isMock: p.isMock,
  };
}

/** Sleeps, but wakes up early with an AbortError if the signal fires. */
export function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

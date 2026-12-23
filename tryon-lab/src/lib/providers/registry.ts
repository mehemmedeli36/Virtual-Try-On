import { FalQueueClient, type FetchFn } from "./fal/client";
import { FAL_MODELS } from "./fal/models";
import { FalProvider } from "./fal/provider";
import { HfSpaceProvider } from "./hf/provider";
import { HF_SPACES } from "./hf/spaces";
import { MockProvider } from "./mock";
import type { TryOnProvider } from "./types";

export interface RegistryOptions {
  falKey: string | null;
  /** Hugging Face token: optional, raises the free GPU quota of the HF spaces. */
  hfToken?: string | null;
  /** Free Hugging Face spaces are on by default. */
  enableHf?: boolean;
  mockDelayMs?: number;
  fetch?: FetchFn;
}

export class ProviderRegistry {
  private readonly byId = new Map<string, TryOnProvider>();

  constructor(providers: TryOnProvider[]) {
    for (const p of providers) {
      if (this.byId.has(p.id)) throw new Error(`Duplicate provider id: ${p.id}`);
      this.byId.set(p.id, p);
    }
  }

  list(): TryOnProvider[] {
    return [...this.byId.values()];
  }

  get(id: string): TryOnProvider | undefined {
    return this.byId.get(id);
  }

  has(id: string): boolean {
    return this.byId.has(id);
  }
}

/** Mock is always available, free HF spaces unless disabled, fal models only when FAL_KEY is set. */
export function createRegistry(options: RegistryOptions): ProviderRegistry {
  const providers: TryOnProvider[] = [new MockProvider({ delayMs: options.mockDelayMs })];
  if (options.enableHf ?? true) {
    for (const space of HF_SPACES) {
      providers.push(new HfSpaceProvider(space, { token: options.hfToken, fetch: options.fetch }));
    }
  }
  if (options.falKey) {
    const client = new FalQueueClient({ apiKey: options.falKey, fetch: options.fetch });
    for (const model of FAL_MODELS) providers.push(new FalProvider(model, client));
  }
  return new ProviderRegistry(providers);
}

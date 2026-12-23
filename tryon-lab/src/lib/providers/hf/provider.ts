import type { TryOnInput, TryOnOutput, TryOnProvider } from "../types";
import type { FetchFn } from "../fal/client";
import { GradioClient } from "./gradio-client";
import type { HfSpaceDef } from "./spaces";

export interface HfProviderOptions {
  token?: string | null;
  fetch?: FetchFn;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  wakeDelayMs?: number;
}

/** Runs a free Hugging Face Space as a TryOnProvider. */
export class HfSpaceProvider implements TryOnProvider {
  readonly isMock = false;
  readonly estimatedCostUsd = 0;
  readonly client: GradioClient;

  constructor(
    readonly space: HfSpaceDef,
    options: HfProviderOptions = {},
  ) {
    this.client = new GradioClient({
      baseUrl: space.baseUrl,
      apiPrefix: space.apiPrefix,
      token: options.token,
      fetch: options.fetch,
      sleep: options.sleep,
      wakeDelayMs: options.wakeDelayMs,
    });
  }

  get id() {
    return this.space.id;
  }
  get label() {
    return this.space.label;
  }
  get description() {
    return this.space.description;
  }
  get supportedCategories() {
    return this.space.supportedCategories;
  }

  async run(input: TryOnInput): Promise<TryOnOutput> {
    const [person, garment] = await Promise.all([
      this.client.upload(input.person.buffer, "person.jpg", input.person.mimeType, input.signal),
      this.client.upload(input.garment.buffer, "garment.jpg", input.garment.mimeType, input.signal),
    ]);
    const output = await this.client.call(
      this.space.apiName,
      this.space.buildData(person, garment, input.category),
      input.signal,
    );
    const file = output[this.space.resultIndex];
    if (file == null) throw new Error("Space returned no result image");
    const image = await this.client.download(file, input.signal);
    return { image, costUsd: 0 };
  }
}

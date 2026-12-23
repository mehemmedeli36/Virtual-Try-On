import { toDataUri } from "../../images/process";
import type { TryOnInput, TryOnOutput, TryOnProvider } from "../types";
import type { FalQueueClient } from "./client";
import type { FalModelDef } from "./models";

/** Adapts one fal model definition to the common TryOnProvider interface. */
export class FalProvider implements TryOnProvider {
  readonly isMock = false;

  constructor(
    private readonly model: FalModelDef,
    private readonly client: FalQueueClient,
  ) {}

  get id() {
    return this.model.id;
  }
  get label() {
    return this.model.label;
  }
  get description() {
    return this.model.description;
  }
  get supportedCategories() {
    return this.model.supportedCategories;
  }
  get estimatedCostUsd() {
    return this.model.estimatedCostUsd;
  }
  get endpoint() {
    return this.model.endpoint;
  }

  async run(input: TryOnInput): Promise<TryOnOutput> {
    const body = this.model.buildInput(
      toDataUri(input.person.buffer, input.person.mimeType),
      toDataUri(input.garment.buffer, input.garment.mimeType),
      input.category,
    );
    const output = await this.client.run(this.model.endpoint, body, input.signal);
    const url = this.model.extractImageUrl(output);
    const image = await this.client.download(url, input.signal);
    return { image, costUsd: this.model.estimatedCostUsd };
  }
}

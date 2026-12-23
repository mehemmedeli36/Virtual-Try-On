import sharp from "sharp";
import type { Category } from "../domain";
import { CATEGORIES } from "../domain";
import { abortableSleep, type TryOnInput, type TryOnOutput, type TryOnProvider } from "./types";

export interface MockProviderOptions {
  delayMs?: number;
  /** 0–1. Probability that a run fails, to test error handling in the UI. */
  failRate?: number;
  random?: () => number;
}

/** Where the garment thumbnail is pasted on the person photo, as fractions of the image. */
export const MOCK_REGIONS: Record<Category, { top: number; heightFraction: number }> = {
  top: { top: 0.2, heightFraction: 0.35 },
  bottom: { top: 0.5, heightFraction: 0.4 },
  full: { top: 0.2, heightFraction: 0.65 },
};

/**
 * Free fake provider. It does not do real try-on: it pastes a half-transparent
 * copy of the garment onto the person photo and stamps "MOCK" on it.
 * Use it to build and test the UI without spending API credits.
 */
export class MockProvider implements TryOnProvider {
  readonly id = "mock";
  readonly label = "Mock (pulsuz, saxta)";
  readonly description = "Real AI deyil: geyimi şəklin üzərinə yapışdırır. UI-ı pulsuz yoxlamaq üçün.";
  readonly supportedCategories = CATEGORIES;
  readonly estimatedCostUsd = 0;
  readonly isMock = true;

  private readonly delayMs: number;
  private readonly failRate: number;
  private readonly random: () => number;

  constructor(options: MockProviderOptions = {}) {
    this.delayMs = options.delayMs ?? 1500;
    this.failRate = options.failRate ?? 0;
    this.random = options.random ?? Math.random;
    if (this.failRate < 0 || this.failRate > 1) throw new Error("failRate must be between 0 and 1");
  }

  async run(input: TryOnInput): Promise<TryOnOutput> {
    await abortableSleep(this.delayMs, input.signal);
    if (this.failRate > 0 && this.random() < this.failRate) {
      throw new Error("Mock provider: simulated failure");
    }

    const person = sharp(input.person.buffer);
    const meta = await person.metadata();
    const width = meta.width ?? 768;
    const height = meta.height ?? 1024;
    const region = MOCK_REGIONS[input.category];

    const garmentHeight = Math.max(1, Math.round(height * region.heightFraction));
    const garmentWidth = Math.max(1, Math.round(width * 0.6));
    const garment = await sharp(input.garment.buffer)
      .resize({ width: garmentWidth, height: garmentHeight, fit: "inside" })
      .ensureAlpha(0.75)
      .png()
      .toBuffer({ resolveWithObject: true });

    const left = Math.max(0, Math.round((width - garment.info.width) / 2));
    const top = Math.min(Math.max(0, Math.round(height * region.top)), Math.max(0, height - garment.info.height));

    const fontSize = Math.max(16, Math.round(width / 14));
    const stamp = Buffer.from(
      `<svg width="${width}" height="${fontSize * 2}" xmlns="http://www.w3.org/2000/svg">` +
        `<rect width="100%" height="100%" fill="rgba(0,0,0,0.55)"/>` +
        `<text x="50%" y="62%" font-family="sans-serif" font-size="${fontSize}" fill="#fff" text-anchor="middle">MOCK · ${input.category}</text>` +
        `</svg>`,
    );

    const image = await person
      .composite([
        { input: garment.data, left, top },
        { input: stamp, left: 0, top: 0 },
      ])
      .jpeg({ quality: 88 })
      .toBuffer();

    return { image, costUsd: 0 };
  }
}

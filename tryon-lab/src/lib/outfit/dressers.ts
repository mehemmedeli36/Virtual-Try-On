import sharp from "sharp";
import type { InputImage } from "../providers/types";
import { GradioClient, type GradioClientOptions } from "../providers/hf/gradio-client";
import { makeCollage } from "./collage";
import type { GeminiGateway } from "./gemini";
import { imageModelInfo } from "./models";
import { buildDressPrompt } from "./prompts";
import type { ItemAnalysis } from "./types";

/** Something that can put clothing items on a person. */
export interface Dresser {
  id: string;
  /** Shown in the UI and stored as `imageModel`. */
  label: string;
  costUsd: number | null;
  free: boolean;
  dress(args: DressArgs): Promise<DressResult>;
}

export interface DressArgs {
  person: InputImage;
  /** Clothing only, already in layer order. */
  clothing: ItemAnalysis[];
  imageById: Map<string, InputImage>;
  signal: AbortSignal;
}

export interface DressResult {
  image: Buffer;
  prompt: string;
}

/**
 * Person first, then each item as its own image when they fit,
 * otherwise all items in one collage. Returns the images and the matching prompt.
 */
export async function prepareDressInputs(
  args: Omit<DressArgs, "signal">,
  maxItemImages: number,
): Promise<{ images: InputImage[]; prompt: string; collage: boolean }> {
  const { person, clothing, imageById } = args;
  if (clothing.length === 0) throw new Error("Geyindirmək üçün heç bir geyim tanınmadı.");
  const itemImages = clothing.map((c) => {
    const img = imageById.get(c.imageId);
    if (!img) throw new Error(`Əşya şəkli tapılmadı: ${c.imageId}`);
    return img;
  });
  if (clothing.length <= maxItemImages) {
    return {
      images: [person, ...itemImages],
      prompt: buildDressPrompt(clothing, (item) => `image ${clothing.indexOf(item) + 2}`),
      collage: false,
    };
  }
  const collage = await makeCollage(itemImages.map((i) => i.buffer));
  return {
    images: [person, { buffer: collage, mimeType: "image/jpeg" }],
    prompt: buildDressPrompt(
      clothing,
      (item) => `item ${clothing.indexOf(item) + 1} in the grid of image 2, left to right, top to bottom`,
    ),
    collage: true,
  };
}

/** Paid: Gemini image model ("Nano Banana"). Needs billing on the API key's project. */
export class GeminiDresser implements Dresser {
  readonly free = false;
  readonly id: string;
  readonly label: string;
  readonly costUsd: number | null;
  private readonly maxItemImages: number;

  constructor(
    private readonly gateway: GeminiGateway,
    private readonly model: string,
  ) {
    const info = imageModelInfo(model);
    this.id = `gemini:${model}`;
    this.label = model;
    this.costUsd = info.costUsd;
    this.maxItemImages = info.maxItemImages;
  }

  async dress(args: DressArgs): Promise<DressResult> {
    const { images, prompt } = await prepareDressInputs(args, this.maxItemImages);
    const image = await this.gateway.generateImage({ model: this.model, prompt, images, signal: args.signal });
    return { image, prompt };
  }
}

export const QWEN_SPACE = {
  spaceId: "Qwen/Qwen-Image-Edit-2509",
  baseUrl: "https://qwen-qwen-image-edit-2509.hf.space",
  apiPrefix: "/gradio_api" as const,
  apiName: "infer",
  /** Works best with 1–3 input images: person + up to 2 items, otherwise a collage. */
  maxItemImages: 2,
};

/** Output size: the person's aspect ratio, longest side 1024, multiples of 16, within the space's 256–2048 range. */
export async function outputSize(person: Buffer): Promise<{ width: number; height: number }> {
  const meta = await sharp(person).metadata();
  const w = meta.width ?? 768;
  const h = meta.height ?? 1024;
  const scale = 1024 / Math.max(w, h);
  const fit = (v: number) => Math.min(2048, Math.max(256, Math.round((v * scale) / 16) * 16));
  return { width: fit(w), height: fit(h) };
}

/**
 * Qwen-Image-Edit-2509 on the official Hugging Face space (multi-image editing).
 * Note: this space asks for 600 s of GPU per call, which free HF accounts are not allowed
 * ("The requested GPU duration (600s) is larger than the maximum allowed"). Needs HF PRO.
 * Not used by default; see QwenFastHfDresser.
 */
export class QwenHfDresser implements Dresser {
  readonly free = true;
  readonly id = "hf:qwen-image-edit-2509";
  readonly label = "Qwen-Image-Edit (pulsuz, Hugging Face)";
  readonly costUsd = 0;
  readonly client: GradioClient;

  constructor(options: Pick<GradioClientOptions, "token" | "fetch" | "sleep" | "wakeDelayMs"> = {}) {
    this.client = new GradioClient({ baseUrl: QWEN_SPACE.baseUrl, apiPrefix: QWEN_SPACE.apiPrefix, ...options });
  }

  async dress(args: DressArgs): Promise<DressResult> {
    const { images, prompt } = await prepareDressInputs(args, QWEN_SPACE.maxItemImages);
    const files = await Promise.all(
      images.map((img, i) => this.client.upload(img.buffer, i === 0 ? "person.jpg" : `item-${i}.jpg`, img.mimeType, args.signal)),
    );
    const { width, height } = await outputSize(args.person.buffer);
    // infer(images, prompt, seed, randomize_seed, true_guidance_scale, num_inference_steps, height, width, rewrite_prompt)
    const output = await this.client.call(
      QWEN_SPACE.apiName,
      [files.map((file) => ({ image: file, caption: null })), prompt, 42, false, 4, 40, height, width, false],
      args.signal,
    );
    const gallery = output[0];
    const first = Array.isArray(gallery) ? (gallery[0] as { image?: unknown } | undefined) : undefined;
    if (!first?.image) throw new Error("Qwen nəticə şəkli qaytarmadı.");
    const image = await this.client.download(first.image, args.signal);
    return { image, prompt };
  }
}

export const QWEN_FAST_SPACE = {
  spaceId: "akhaliq/Qwen-Image-Edit-2509",
  baseUrl: "https://akhaliq-qwen-image-edit-2509.hf.space",
  apiPrefix: "/gradio_api" as const,
  apiName: "edit_images",
  /** Exactly two input images: the person and one item (or a collage of all items). */
  maxItemImages: 1,
  negativePrompt: "different person, changed face, deformed hands, extra limbs, blurry, low quality",
};

/**
 * Free and fast: Qwen-Image-Edit-2509 with the 8-step Lightning LoRA on a community HF space
 * that asks for only 60 s of GPU per call, so it works on a free Hugging Face account.
 * (The official Qwen space asks for 600 s, which free accounts are not allowed.)
 */
export class QwenFastHfDresser implements Dresser {
  readonly free = true;
  readonly id = "hf:qwen-image-edit-2509-fast";
  readonly label = "Qwen-Image-Edit Fast (pulsuz, Hugging Face)";
  readonly costUsd = 0;
  readonly client: GradioClient;

  constructor(options: Pick<GradioClientOptions, "token" | "fetch" | "sleep" | "wakeDelayMs"> = {}) {
    this.client = new GradioClient({ baseUrl: QWEN_FAST_SPACE.baseUrl, apiPrefix: QWEN_FAST_SPACE.apiPrefix, ...options });
  }

  async dress(args: DressArgs): Promise<DressResult> {
    const { images, prompt } = await prepareDressInputs(args, QWEN_FAST_SPACE.maxItemImages);
    const [person, items] = await Promise.all([
      this.client.upload(images[0].buffer, "person.jpg", images[0].mimeType, args.signal),
      this.client.upload(images[1].buffer, "items.jpg", images[1].mimeType, args.signal),
    ]);
    // edit_images(image1, image2, prompt, seed, true_cfg_scale, negative_prompt, num_steps, guidance_scale)
    const output = await this.client.call(
      QWEN_FAST_SPACE.apiName,
      [person, items, prompt, 42, 1.0, QWEN_FAST_SPACE.negativePrompt, 8, 1.0],
      args.signal,
    );
    if (output[0] == null) throw new Error("Qwen nəticə şəkli qaytarmadı.");
    const image = await this.client.download(output[0], args.signal);
    return { image, prompt };
  }
}

/** Orders the dressers for a mode. Gemini needs a gateway; Qwen is always possible. */
export function buildDressers(
  mode: "auto" | "gemini" | "free" | "free-first",
  gemini: Dresser | null,
  free: Dresser,
): Dresser[] {
  switch (mode) {
    case "gemini":
      return gemini ? [gemini] : [];
    case "free":
      return [free];
    case "free-first":
      return gemini ? [free, gemini] : [free];
    default:
      return gemini ? [gemini, free] : [free];
  }
}

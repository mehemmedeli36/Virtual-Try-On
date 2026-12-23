import sharp from "sharp";
import { createHash } from "node:crypto";
import { badRequest, payloadTooLarge, unsupportedMedia } from "../errors";

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB
export const MIN_DIMENSION = 256; // px, shortest side
export const MAX_DIMENSION = 1024; // px, longest side after normalization
export const ALLOWED_FORMATS = ["jpeg", "png", "webp"] as const;

export interface ProcessedImage {
  buffer: Buffer;
  mimeType: "image/jpeg";
  width: number;
  height: number;
  sizeBytes: number;
  sha256: string;
}

export function sha256(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex");
}

/**
 * Validates an uploaded image and normalizes it:
 * - only JPEG / PNG / WebP (checked from the file content, not the file name)
 * - at most 10 MB, shortest side at least 256 px
 * - EXIF rotation applied, longest side scaled down to 1024 px, converted to JPEG
 *
 * Normalizing keeps provider requests small (some models reject > 1–2 MP)
 * and makes results comparable between providers.
 */
export async function processUpload(input: Buffer): Promise<ProcessedImage> {
  if (input.length === 0) throw badRequest("Fayl boşdur.", "empty_file");
  if (input.length > MAX_UPLOAD_BYTES) {
    throw payloadTooLarge(`Şəkil çox böyükdür (maksimum ${MAX_UPLOAD_BYTES / 1024 / 1024} MB).`);
  }

  let meta: Awaited<ReturnType<ReturnType<typeof sharp>["metadata"]>>;
  try {
    meta = await sharp(input).metadata();
  } catch {
    throw unsupportedMedia("Fayl şəkil kimi oxuna bilmədi.");
  }

  const format = meta.format as string | undefined;
  if (!format || !(ALLOWED_FORMATS as readonly string[]).includes(format)) {
    throw unsupportedMedia(`Yalnız JPG, PNG və WebP qəbul olunur (göndərilən: ${format ?? "naməlum"}).`);
  }
  if (!meta.width || !meta.height) throw unsupportedMedia("Şəklin ölçüləri oxuna bilmədi.");

  // Orientation 5–8 means width/height are swapped once rotated.
  const rotated = (meta.orientation ?? 1) >= 5;
  const width = rotated ? meta.height : meta.width;
  const height = rotated ? meta.width : meta.height;
  if (Math.min(width, height) < MIN_DIMENSION) {
    throw badRequest(
      `Şəkil çox kiçikdir (${width}×${height}). Ən kiçik tərəf ən azı ${MIN_DIMENSION}px olmalıdır.`,
      "too_small",
    );
  }

  const { data, info } = await sharp(input)
    .rotate()
    .resize({ width: MAX_DIMENSION, height: MAX_DIMENSION, fit: "inside", withoutEnlargement: true })
    .flatten({ background: "#ffffff" })
    .jpeg({ quality: 90 })
    .toBuffer({ resolveWithObject: true });

  return {
    buffer: data,
    mimeType: "image/jpeg",
    width: info.width,
    height: info.height,
    sizeBytes: data.length,
    sha256: sha256(data),
  };
}

/** Normalizes a provider result (any format sharp can read) to JPEG without resizing. */
export async function processResult(input: Buffer): Promise<ProcessedImage> {
  if (input.length === 0) throw new Error("Provider returned an empty image");
  const { data, info } = await sharp(input)
    .rotate()
    .flatten({ background: "#ffffff" })
    .jpeg({ quality: 92 })
    .toBuffer({ resolveWithObject: true });
  return {
    buffer: data,
    mimeType: "image/jpeg",
    width: info.width,
    height: info.height,
    sizeBytes: data.length,
    sha256: sha256(data),
  };
}

export function toDataUri(buffer: Buffer, mimeType: string): string {
  return `data:${mimeType};base64,${buffer.toString("base64")}`;
}

/** Decodes a `data:<mime>;base64,<payload>` URI. Returns null if it is not one. */
export function fromDataUri(uri: string): { mimeType: string; buffer: Buffer } | null {
  const match = /^data:([^;,]+)(;base64)?,(.*)$/s.exec(uri);
  if (!match) return null;
  const [, mimeType, isBase64, payload] = match;
  const buffer = isBase64 ? Buffer.from(payload, "base64") : Buffer.from(decodeURIComponent(payload), "utf8");
  return { mimeType, buffer };
}

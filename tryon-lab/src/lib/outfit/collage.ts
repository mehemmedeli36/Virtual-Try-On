import sharp from "sharp";

export interface CollageOptions {
  cell?: number;
  gap?: number;
  maxColumns?: number;
}

/**
 * Puts several item photos into one grid image (white background).
 * Used when the image model accepts fewer reference images than the user uploaded.
 */
export async function makeCollage(images: Buffer[], options: CollageOptions = {}): Promise<Buffer> {
  if (images.length === 0) throw new Error("Collage needs at least one image");
  const cell = options.cell ?? 512;
  const gap = options.gap ?? 16;
  const columns = Math.min(options.maxColumns ?? 3, images.length);
  const rows = Math.ceil(images.length / columns);
  const width = columns * cell + (columns + 1) * gap;
  const height = rows * cell + (rows + 1) * gap;

  const tiles = await Promise.all(
    images.map((img) =>
      sharp(img)
        .rotate()
        .resize({ width: cell, height: cell, fit: "contain", background: "#ffffff" })
        .flatten({ background: "#ffffff" })
        .png()
        .toBuffer(),
    ),
  );

  return sharp({ create: { width, height, channels: 3, background: "#ffffff" } })
    .composite(
      tiles.map((input, i) => ({
        input,
        left: gap + (i % columns) * (cell + gap),
        top: gap + Math.floor(i / columns) * (cell + gap),
      })),
    )
    .jpeg({ quality: 90 })
    .toBuffer();
}

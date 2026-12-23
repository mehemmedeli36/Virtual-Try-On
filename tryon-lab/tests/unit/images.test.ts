import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { AppError } from "@/lib/errors";
import {
  MAX_DIMENSION,
  MAX_UPLOAD_BYTES,
  MIN_DIMENSION,
  fromDataUri,
  processResult,
  processUpload,
  sha256,
  toDataUri,
} from "@/lib/images/process";
import { makeImage } from "../helpers";

async function expectAppError(p: Promise<unknown>, status: number, code?: string) {
  const err = await p.then(
    () => null,
    (e) => e,
  );
  expect(err).toBeInstanceOf(AppError);
  expect((err as AppError).status).toBe(status);
  if (code) expect((err as AppError).code).toBe(code);
}

describe("processUpload: accepted formats", () => {
  it.each(["jpeg", "png", "webp"] as const)("accepts %s and converts it to JPEG", async (format) => {
    const out = await processUpload(await makeImage(600, 800, format));
    expect(out.mimeType).toBe("image/jpeg");
    expect((await sharp(out.buffer).metadata()).format).toBe("jpeg");
  });

  it.each(["gif", "tiff"] as const)("rejects %s with 415", async (format) => {
    await expectAppError(processUpload(await makeImage(600, 800, format)), 415);
  });

  it("rejects text pretending to be an image", async () => {
    await expectAppError(processUpload(Buffer.from("hello, I am not an image")), 415);
  });

  it("rejects random bytes", async () => {
    await expectAppError(processUpload(Buffer.from(Array.from({ length: 2048 }, (_, i) => (i * 37) % 256))), 415);
  });

  it("rejects an SVG", async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="600" height="800"><rect width="600" height="800"/></svg>');
    await expectAppError(processUpload(svg), 415);
  });

  it("rejects a truncated JPEG", async () => {
    const full = await makeImage(600, 800);
    await expectAppError(processUpload(full.subarray(0, 20)), 415);
  });
});

describe("processUpload: size limits", () => {
  it("rejects an empty buffer with 400 empty_file", async () => {
    await expectAppError(processUpload(Buffer.alloc(0)), 400, "empty_file");
  });

  it("rejects files over the byte limit with 413", async () => {
    await expectAppError(processUpload(Buffer.alloc(MAX_UPLOAD_BYTES + 1)), 413);
  });

  it.each([
    [MIN_DIMENSION - 1, 800],
    [800, MIN_DIMENSION - 1],
    [100, 100],
    [10, 2000],
  ])("rejects %ix%i as too small", async (w, h) => {
    await expectAppError(processUpload(await makeImage(w, h)), 400, "too_small");
  });

  it("accepts exactly the minimum size", async () => {
    const out = await processUpload(await makeImage(MIN_DIMENSION, MIN_DIMENSION));
    expect(out.width).toBe(MIN_DIMENSION);
    expect(out.height).toBe(MIN_DIMENSION);
  });
});

describe("processUpload: resizing", () => {
  it("keeps small images at their size", async () => {
    const out = await processUpload(await makeImage(600, 800));
    expect([out.width, out.height]).toEqual([600, 800]);
  });

  it.each([
    [2000, 3000, 683, 1024],
    [3000, 2000, 1024, 683],
    [4000, 4000, 1024, 1024],
    [1024, 1500, 699, 1024],
    [1025, 300, 1024, 300],
  ])("scales %ix%i down to %ix%i", async (w, h, ew, eh) => {
    const out = await processUpload(await makeImage(w, h));
    expect(Math.max(out.width, out.height)).toBe(MAX_DIMENSION);
    expect(out.width).toBeCloseTo(ew, -1);
    expect(out.height).toBeCloseTo(eh, -1);
  });

  it("never enlarges", async () => {
    const out = await processUpload(await makeImage(300, 400));
    expect([out.width, out.height]).toEqual([300, 400]);
  });

  it("applies EXIF orientation (90° rotation swaps width and height)", async () => {
    const rotated = await sharp({ create: { width: 800, height: 600, channels: 3, background: "#888" } })
      .jpeg()
      .withMetadata({ orientation: 6 })
      .toBuffer();
    const out = await processUpload(rotated);
    expect([out.width, out.height]).toEqual([600, 800]);
  });

  it("checks the minimum size after EXIF rotation", async () => {
    // Stored 1000x200, displayed 200x1000 → shortest side 200 < 256
    const rotated = await sharp({ create: { width: 1000, height: 200, channels: 3, background: "#888" } })
      .jpeg()
      .withMetadata({ orientation: 8 })
      .toBuffer();
    await expectAppError(processUpload(rotated), 400, "too_small");
  });

  it("flattens transparency onto white", async () => {
    const transparent = await sharp({ create: { width: 300, height: 300, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
      .png()
      .toBuffer();
    const out = await processUpload(transparent);
    const { data } = await sharp(out.buffer).raw().toBuffer({ resolveWithObject: true });
    expect(data[0]).toBeGreaterThan(240);
    expect(data[1]).toBeGreaterThan(240);
    expect(data[2]).toBeGreaterThan(240);
  });
});

describe("processUpload: metadata", () => {
  it("reports size and hash of the output", async () => {
    const out = await processUpload(await makeImage(600, 800));
    expect(out.sizeBytes).toBe(out.buffer.length);
    expect(out.sha256).toBe(sha256(out.buffer));
    expect(out.sha256).toMatch(/^[a-f0-9]{64}$/);
  });

  it("is deterministic for the same input", async () => {
    const input = await makeImage(600, 800);
    const [a, b] = await Promise.all([processUpload(input), processUpload(input)]);
    expect(a.sha256).toBe(b.sha256);
  });

  it("gives different hashes for different images", async () => {
    const a = await processUpload(await makeImage(600, 800, "jpeg", { r: 1, g: 2, b: 3 }));
    const b = await processUpload(await makeImage(600, 800, "jpeg", { r: 250, g: 2, b: 3 }));
    expect(a.sha256).not.toBe(b.sha256);
  });
});

describe("processResult", () => {
  it("converts PNG output to JPEG without resizing", async () => {
    const out = await processResult(await makeImage(1500, 2000, "png"));
    expect(out.mimeType).toBe("image/jpeg");
    expect([out.width, out.height]).toEqual([1500, 2000]);
  });

  it("accepts webp output", async () => {
    const out = await processResult(await makeImage(400, 500, "webp"));
    expect(out.width).toBe(400);
  });

  it("throws on an empty buffer", async () => {
    await expect(processResult(Buffer.alloc(0))).rejects.toThrow(/empty/);
  });

  it("throws on garbage", async () => {
    await expect(processResult(Buffer.from("nope"))).rejects.toThrow();
  });
});

describe("sha256", () => {
  it("matches a known value", () => {
    expect(sha256(Buffer.from("abc"))).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});

describe("data URIs", () => {
  it("round-trips binary data", () => {
    const buf = Buffer.from([0, 1, 2, 254, 255]);
    const uri = toDataUri(buf, "image/png");
    expect(uri.startsWith("data:image/png;base64,")).toBe(true);
    const back = fromDataUri(uri);
    expect(back?.mimeType).toBe("image/png");
    expect(back?.buffer.equals(buf)).toBe(true);
  });

  it("decodes non-base64 data URIs", () => {
    const back = fromDataUri("data:text/plain,hello%20world");
    expect(back?.buffer.toString()).toBe("hello world");
  });

  it.each(["https://example.com/a.png", "", "data:", "not a uri"])("returns null for %j", (s) => {
    expect(fromDataUri(s)).toBeNull();
  });
});

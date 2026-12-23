import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { CATEGORIES } from "@/lib/domain";
import { MOCK_REGIONS, MockProvider } from "@/lib/providers/mock";
import { abortableSleep, toProviderInfo } from "@/lib/providers/types";
import { makeImage } from "../helpers";

async function input(category: (typeof CATEGORIES)[number] = "top", signal?: AbortSignal) {
  return {
    person: { buffer: await makeImage(600, 800, "jpeg", { r: 20, g: 20, b: 200 }), mimeType: "image/jpeg" },
    garment: { buffer: await makeImage(400, 400, "jpeg", { r: 250, g: 250, b: 0 }), mimeType: "image/jpeg" },
    category,
    signal,
  };
}

describe("MockProvider info", () => {
  const p = new MockProvider({ delayMs: 0 });
  it("is free and marked as mock", () => {
    expect(p.id).toBe("mock");
    expect(p.isMock).toBe(true);
    expect(p.estimatedCostUsd).toBe(0);
  });
  it("supports all categories", () => {
    expect([...p.supportedCategories]).toEqual([...CATEGORIES]);
  });
  it("converts to plain info", () => {
    const info = toProviderInfo(p);
    expect(info).toEqual({
      id: "mock",
      label: p.label,
      description: p.description,
      supportedCategories: ["top", "bottom", "full"],
      estimatedCostUsd: 0,
      isMock: true,
    });
    expect("run" in info).toBe(false);
  });
});

describe("MockProvider.run", () => {
  it.each(CATEGORIES)("returns a JPEG of the person's size for %s", async (category) => {
    const out = await new MockProvider({ delayMs: 0 }).run(await input(category));
    const meta = await sharp(out.image).metadata();
    expect(meta.format).toBe("jpeg");
    expect([meta.width, meta.height]).toEqual([600, 800]);
    expect(out.costUsd).toBe(0);
  });

  it("pastes the garment in the category's region", async () => {
    const out = await new MockProvider({ delayMs: 0 }).run(await input("bottom"));
    const { data, info } = await sharp(out.image).raw().toBuffer({ resolveWithObject: true });
    const px = (x: number, y: number) => {
      const i = (y * info.width + x) * info.channels;
      return [data[i], data[i + 1], data[i + 2]];
    };
    // Middle of the bottom region should be yellow-ish (garment), the very bottom edge blue (person).
    const yMid = Math.round(800 * (MOCK_REGIONS.bottom.top + MOCK_REGIONS.bottom.heightFraction / 2));
    const [r, g, b] = px(300, yMid);
    expect(r).toBeGreaterThan(150);
    expect(g).toBeGreaterThan(150);
    expect(b).toBeLessThan(120);
    const [, , blue] = px(5, 795);
    expect(blue).toBeGreaterThan(150);
  });

  it("changes the image (it is not a copy of the input)", async () => {
    const i = await input();
    const out = await new MockProvider({ delayMs: 0 }).run(i);
    expect(out.image.equals(i.person.buffer)).toBe(false);
  });

  it("waits for the configured delay", async () => {
    const t = Date.now();
    await new MockProvider({ delayMs: 120 }).run(await input());
    expect(Date.now() - t).toBeGreaterThanOrEqual(110);
  });

  it("can be aborted during the delay", async () => {
    const controller = new AbortController();
    const p = new MockProvider({ delayMs: 5000 }).run(await input("top", controller.signal));
    controller.abort(new DOMException("stop", "AbortError"));
    await expect(p).rejects.toThrow(/stop/);
  });

  it("fails immediately on an already aborted signal", async () => {
    await expect(new MockProvider({ delayMs: 0 }).run(await input("top", AbortSignal.abort()))).rejects.toBeDefined();
  });

  it("simulates failures with failRate", async () => {
    const p = new MockProvider({ delayMs: 0, failRate: 0.5, random: () => 0.1 });
    await expect(p.run(await input())).rejects.toThrow(/simulated failure/);
  });

  it("succeeds when random is above failRate", async () => {
    const p = new MockProvider({ delayMs: 0, failRate: 0.5, random: () => 0.9 });
    await expect(p.run(await input())).resolves.toBeDefined();
  });

  it.each([-0.1, 1.1])("rejects failRate %s", (failRate) => {
    expect(() => new MockProvider({ failRate })).toThrow(/failRate/);
  });

  it("handles a garment larger than the person", async () => {
    const i = await input();
    i.garment.buffer = await makeImage(2000, 3000);
    const out = await new MockProvider({ delayMs: 0 }).run(i);
    expect((await sharp(out.image).metadata()).width).toBe(600);
  });

  it("handles a small, wide person image", async () => {
    const i = await input("full");
    i.person.buffer = await makeImage(1000, 300);
    const out = await new MockProvider({ delayMs: 0 }).run(i);
    expect((await sharp(out.image).metadata()).height).toBe(300);
  });
});

describe("abortableSleep", () => {
  it("resolves after the delay", async () => {
    await expect(abortableSleep(5)).resolves.toBeUndefined();
  });
  it("rejects with the abort reason", async () => {
    const c = new AbortController();
    const p = abortableSleep(10_000, c.signal);
    c.abort(new Error("cancelled"));
    await expect(p).rejects.toThrow("cancelled");
  });
  it("rejects right away if already aborted", async () => {
    await expect(abortableSleep(10_000, AbortSignal.abort(new Error("pre")))).rejects.toThrow("pre");
  });
  it("rejects with a timeout signal", async () => {
    await expect(abortableSleep(10_000, AbortSignal.timeout(10))).rejects.toMatchObject({ name: "TimeoutError" });
  });
});

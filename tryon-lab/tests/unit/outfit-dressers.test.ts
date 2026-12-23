import sharp from "sharp";
import { describe, expect, it } from "vitest";
import {
  buildDressers,
  GeminiDresser,
  outputSize,
  prepareDressInputs,
  QWEN_SPACE,
  QwenHfDresser,
  type Dresser,
  type DressArgs,
} from "@/lib/outfit/dressers";
import { GeminiError } from "@/lib/outfit/gemini";
import type { ItemAnalysis, ItemType } from "@/lib/outfit/types";
import type { InputImage } from "@/lib/providers/types";
import { createTestApp, FakeGemini, fakeFetch, jsonResponse, makeImage } from "../helpers";
import { OutfitService } from "@/lib/outfit/outfit-service";

const ID = (n: number) => n.toString(16).padStart(24, "0");

function item(type: ItemType, n: number): ItemAnalysis {
  return { imageId: ID(n), type, name: `n${n}`, description: `desc-${n}`, color: "", isClothing: true };
}

async function args(count: number): Promise<DressArgs> {
  const person = { buffer: await makeImage(600, 900), mimeType: "image/jpeg" };
  const types: ItemType[] = ["top", "bottom", "shoes", "hat", "outerwear", "bag", "accessory", "other"];
  const clothing = Array.from({ length: count }, (_, i) => item(types[i % types.length], i + 1));
  const imageById = new Map<string, InputImage>();
  for (const c of clothing) imageById.set(c.imageId, { buffer: await makeImage(300, 300, "jpeg", { r: 40, g: 40, b: 40 }), mimeType: "image/jpeg" });
  return { person, clothing, imageById, signal: new AbortController().signal };
}

const sse = (event: string, data: unknown) =>
  new Response(`event: ${event}\ndata: ${typeof data === "string" ? data : JSON.stringify(data)}\n\n`);

// ---------------------------------------------------------------- prepareDressInputs

describe("prepareDressInputs", () => {
  it("sends items separately when they fit", async () => {
    const a = await args(3);
    const r = await prepareDressInputs(a, 3);
    expect(r.collage).toBe(false);
    expect(r.images).toHaveLength(4);
    expect(r.images[0]).toBe(a.person);
    expect(r.prompt).toContain("desc-1 (image 2)");
    expect(r.prompt).toContain("desc-3 (image 4)");
  });

  it("uses one collage when there are too many items", async () => {
    const a = await args(5);
    const r = await prepareDressInputs(a, 2);
    expect(r.collage).toBe(true);
    expect(r.images).toHaveLength(2);
    expect((await sharp(r.images[1].buffer).metadata()).format).toBe("jpeg");
    expect(r.prompt).toContain("desc-5 (item 5 in the grid of image 2");
  });

  it("exactly at the limit there is no collage", async () => {
    expect((await prepareDressInputs(await args(2), 2)).collage).toBe(false);
  });

  it("throws without clothing", async () => {
    const a = await args(0);
    await expect(prepareDressInputs(a, 2)).rejects.toThrow(/heç bir geyim/);
  });

  it("throws when an item image is missing", async () => {
    const a = await args(2);
    a.imageById.delete(ID(2));
    await expect(prepareDressInputs(a, 5)).rejects.toThrow(/Əşya şəkli tapılmadı/);
  });
});

// ---------------------------------------------------------------- outputSize

describe("outputSize", () => {
  it.each([
    [600, 900, 688, 1024],
    [900, 600, 1024, 688],
    [1000, 1000, 1024, 1024],
    [300, 3000, 256, 1024],
  ])("%ix%i → %ix%i", async (w, h, ew, eh) => {
    const size = await outputSize(await makeImage(w, h));
    expect(size).toEqual({ width: ew, height: eh });
  });

  it("returns multiples of 16 within 256–2048", async () => {
    for (const [w, h] of [[611, 799], [1024, 333], [257, 1999]]) {
      const s = await outputSize(await makeImage(w, h));
      for (const v of [s.width, s.height]) {
        expect(v % 16).toBe(0);
        expect(v).toBeGreaterThanOrEqual(256);
        expect(v).toBeLessThanOrEqual(2048);
      }
    }
  });
});

// ---------------------------------------------------------------- GeminiDresser

describe("GeminiDresser", () => {
  it("is paid and labelled by model", () => {
    const d = new GeminiDresser(new FakeGemini(), "gemini-3.1-flash-image");
    expect(d).toMatchObject({ id: "gemini:gemini-3.1-flash-image", label: "gemini-3.1-flash-image", costUsd: 0.067, free: false });
  });

  it("passes model, prompt, images and signal to the gateway", async () => {
    const g = new FakeGemini();
    const a = await args(2);
    const out = await new GeminiDresser(g, "gemini-3.1-flash-image").dress(a);
    expect(out.image.length).toBeGreaterThan(0);
    expect(g.imageCalls[0]).toMatchObject({ model: "gemini-3.1-flash-image", prompt: out.prompt, signal: a.signal });
    expect(g.imageCalls[0].images).toHaveLength(3);
  });

  it("uses a collage for models with few references", async () => {
    const g = new FakeGemini();
    await new GeminiDresser(g, "gemini-2.5-flash-image").dress(await args(4));
    expect(g.imageCalls[0].images).toHaveLength(2);
  });

  it("propagates gateway errors", async () => {
    const g = new FakeGemini();
    g.dress = async () => {
      throw new GeminiError("billing", "quota");
    };
    await expect(new GeminiDresser(g, "m").dress(await args(1))).rejects.toThrow("billing");
  });
});

// ---------------------------------------------------------------- QwenHfDresser

function qwenRoutes(result: unknown, png: Buffer) {
  let n = 0;
  return fakeFetch([
    [`${QWEN_SPACE.baseUrl}/gradio_api/upload`, () => jsonResponse([`/tmp/up-${++n}.jpg`])],
    [`${QWEN_SPACE.baseUrl}/gradio_api/call/infer`, () => jsonResponse({ event_id: "q1" })],
    [`${QWEN_SPACE.baseUrl}/gradio_api/call/infer/q1`, () => sse("complete", result)],
    [/\/file=/, () => new Response(new Uint8Array(png))],
  ]);
}

describe("QwenHfDresser", () => {
  it("is free and points at the Qwen space", () => {
    const d = new QwenHfDresser();
    expect(d).toMatchObject({ free: true, costUsd: 0 });
    expect(d.client.baseUrl).toBe("https://qwen-qwen-image-edit-2509.hf.space");
    expect(d.client.apiPrefix).toBe("/gradio_api");
  });

  it("uploads images, calls /infer with the documented parameter order, downloads the first result", async () => {
    const png = await makeImage(688, 1024, "png");
    const f = qwenRoutes([[{ image: { path: "/tmp/out.webp", url: null }, caption: null }], 42], png);
    const a = await args(2);
    const out = await new QwenHfDresser({ fetch: f.fn }).dress(a);
    expect(out.image.equals(png)).toBe(true);

    expect(f.calls.filter((c) => c.url.endsWith("/upload"))).toHaveLength(3);
    const call = f.calls.find((c) => c.url.endsWith("/call/infer"))!;
    const data = (call.body as { data: unknown[] }).data;
    expect(data).toHaveLength(9);
    const gallery = data[0] as Array<{ image: { path: string; meta: unknown }; caption: null }>;
    expect(gallery).toHaveLength(3);
    expect(gallery.every((g) => g.caption === null && g.image.path.startsWith("/tmp/up-"))).toBe(true);
    expect(data[1]).toBe(out.prompt);
    expect(data[2]).toBe(42); // seed
    expect(data[3]).toBe(false); // randomize_seed
    expect(data[4]).toBeGreaterThanOrEqual(1); // true_guidance_scale 1–10
    expect(data[4]).toBeLessThanOrEqual(10);
    expect(data[5]).toBeGreaterThanOrEqual(1); // steps 1–50
    expect(data[5]).toBeLessThanOrEqual(50);
    expect([data[6], data[7]]).toEqual([1024, 688]); // height, width from the person photo
    expect(data[8]).toBe(false); // keep our prompt as is
    expect(f.calls.at(-1)!.url).toBe(`${QWEN_SPACE.baseUrl}/gradio_api/file=/tmp/out.webp`);
  });

  it("uploads the person first as person.jpg", async () => {
    const f = qwenRoutes([[{ image: { path: "/r.png" } }]], await makeImage(300, 300, "png"));
    await new QwenHfDresser({ fetch: f.fn }).dress(await args(1));
    const names = await Promise.all(
      f.calls.filter((c) => c.url.endsWith("/upload")).map((c) => ((c.body as FormData).get("files") as File).name),
    );
    expect(names).toContain("person.jpg");
    expect(names).toContain("item-1.jpg");
  });

  it("makes a collage for more than 2 items", async () => {
    const f = qwenRoutes([[{ image: { path: "/r.png" } }]], await makeImage(300, 300, "png"));
    const out = await new QwenHfDresser({ fetch: f.fn }).dress(await args(4));
    expect(f.calls.filter((c) => c.url.endsWith("/upload"))).toHaveLength(2);
    expect(out.prompt).toContain("grid of image 2");
  });

  it("sends the HF token", async () => {
    const f = qwenRoutes([[{ image: { path: "/r.png" } }]], await makeImage(300, 300, "png"));
    await new QwenHfDresser({ fetch: f.fn, token: "hf_q" }).dress(await args(1));
    expect(f.calls.every((c) => c.headers.authorization === "Bearer hf_q")).toBe(true);
  });

  it.each([[[]], [[[]]], [["not-a-gallery"]], [[[{ caption: "x" }]]]])("fails clearly for output %j", async (result) => {
    const f = qwenRoutes(result, Buffer.alloc(0));
    await expect(new QwenHfDresser({ fetch: f.fn }).dress(await args(1))).rejects.toThrow(/Qwen nəticə şəkli qaytarmadı/);
  });

  it("surfaces the space's quota error", async () => {
    const f = fakeFetch([
      [/upload/, () => jsonResponse(["/u.jpg"])],
      [`${QWEN_SPACE.baseUrl}/gradio_api/call/infer`, () => jsonResponse({ event_id: "q" })],
      [`${QWEN_SPACE.baseUrl}/gradio_api/call/infer/q`, () => sse("error", "You have exceeded your GPU quota")],
    ]);
    await expect(new QwenHfDresser({ fetch: f.fn }).dress(await args(1))).rejects.toThrow(/GPU quota/);
  });
});

// ---------------------------------------------------------------- buildDressers

describe("buildDressers", () => {
  const gemini = { id: "g" } as Dresser;
  const free = { id: "q" } as Dresser;
  it.each([
    ["auto", true, ["g", "q"]],
    ["auto", false, ["q"]],
    ["gemini", true, ["g"]],
    ["gemini", false, []],
    ["free", true, ["q"]],
    ["free", false, ["q"]],
    ["free-first", true, ["q", "g"]],
    ["free-first", false, ["q"]],
  ] as const)("%s (gemini available: %s) → %j", (mode, hasGemini, expected) => {
    expect(buildDressers(mode, hasGemini ? gemini : null, free).map((d) => d.id)).toEqual(expected);
  });
});

// ---------------------------------------------------------------- fallback inside OutfitService

class StubDresser implements Dresser {
  calls = 0;
  constructor(
    readonly id: string,
    readonly free: boolean,
    readonly costUsd: number | null,
    private readonly behavior: () => Promise<Buffer>,
    readonly label = `Stub ${id}`,
  ) {}
  async dress() {
    this.calls++;
    return { image: await this.behavior(), prompt: `prompt-${this.id}` };
  }
}

function serviceWith(dressers: Dresser[]) {
  const app = createTestApp();
  const svc = new OutfitService({
    repo: app.repo,
    storage: app.storage,
    gateway: app.gemini,
    textModel: "t",
    imageModel: "gemini-3.1-flash-image",
    dressers,
    timeoutMs: 5000,
    schedule: (task) => {
      app.tasks.push(task());
    },
  });
  return { app, svc };
}

async function runWith(dressers: Dresser[]) {
  const { app, svc } = serviceWith(dressers);
  const person = await app.service.uploadImage(await makeImage(600, 800), "person");
  const g = await app.service.uploadImage(await makeImage(400, 400), "garment");
  const o = await svc.create({ personImageId: person.id, itemImageIds: [g.id] });
  await app.flush();
  return svc.get(o.id);
}

describe("OutfitService dresser fallback", () => {
  const ok = () => makeImage(300, 400, "png");
  const fail = (msg: string) => async () => {
    throw new Error(msg);
  };

  it("uses the first dresser when it works and does not call the second", async () => {
    const a = new StubDresser("a", false, 0.067, ok);
    const b = new StubDresser("b", true, 0, ok);
    const o = await runWith([a, b]);
    expect(o.imageModel).toBe("Stub a");
    expect(o.prompt).toBe("prompt-a");
    expect(o.costUsd).toBe(0.067);
    expect(o.dressError).toBeNull();
    expect(b.calls).toBe(0);
  });

  it("falls back to the free dresser when the paid one fails (no billing)", async () => {
    const a = new StubDresser("a", false, 0.067, fail("billing yoxdur"));
    const b = new StubDresser("b", true, 0, ok);
    const o = await runWith([a, b]);
    expect(o.status).toBe("completed");
    expect(o.resultImageId).not.toBeNull();
    expect(o.imageModel).toBe("Stub b");
    expect(o.costUsd).toBe(0);
    expect(o.dressError).toMatch(/Əvvəlki cəhd alınmadı — Stub a: billing yoxdur/);
  });

  it("reports every error when all dressers fail", async () => {
    const o = await runWith([new StubDresser("a", false, 0.067, fail("billing")), new StubDresser("b", true, 0, fail("GPU quota"))]);
    expect(o.status).toBe("completed");
    expect(o.resultImageId).toBeNull();
    expect(o.dressError).toBe("Stub a: billing | Stub b: GPU quota");
    expect(o.costUsd).toBeNull();
    expect(o.advice).not.toBeNull();
  });

  it("a single dresser's error is shown without a label", async () => {
    const o = await runWith([new StubDresser("a", false, 0.067, fail("billing"))]);
    expect(o.dressError).toBe("billing");
  });

  it("falls back when the first dresser returns an unreadable image", async () => {
    const a = new StubDresser("a", false, 0.1, async () => Buffer.from("garbage"));
    const b = new StubDresser("b", true, 0, ok);
    const o = await runWith([a, b]);
    expect(o.imageModel).toBe("Stub b");
  });

  it("with no dressers reports that dressing is not connected", async () => {
    const o = await runWith([]);
    expect(o.dressError).toMatch(/qoşulmayıb/);
  });

  it("info lists the dressers in order", () => {
    const { svc } = serviceWith([new StubDresser("a", false, 0.067, ok), new StubDresser("b", true, 0, ok)]);
    expect(svc.info().dressers).toEqual([
      { id: "a", label: "Stub a", costUsd: 0.067, free: false },
      { id: "b", label: "Stub b", costUsd: 0, free: true },
    ]);
    expect(svc.info().estimatedCostUsd).toBe(0.067);
  });
});

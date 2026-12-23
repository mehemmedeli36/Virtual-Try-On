import { describe, expect, it } from "vitest";
import { FalQueueClient } from "@/lib/providers/fal/client";
import { FAL_MODELS, type FalModelDef } from "@/lib/providers/fal/models";
import { FalProvider } from "@/lib/providers/fal/provider";
import { createRegistry, ProviderRegistry } from "@/lib/providers/registry";
import { MockProvider } from "@/lib/providers/mock";
import { HF_SPACES } from "@/lib/providers/hf/spaces";
import { FakeProvider, fakeFetch, jsonResponse, makeImage } from "../helpers";

const fashn = FAL_MODELS.find((m) => m.id === "fal-fashn-v1.6")!;
/** A model shaped like the ones that return a single `image` object instead of `images[]`. */
const singleImageModel: FalModelDef = {
  ...FAL_MODELS[0],
  id: "fal-single",
  endpoint: "fal-ai/single-image/tryon",
  buildInput: (personUri, garmentUri, category) => ({ human_image_url: personUri, garment_image_url: garmentUri, garment_type: category }),
};

function routesFor(endpoint: string, output: unknown, imageBytes: Buffer) {
  const app = endpoint.split("/").slice(0, 2).join("/");
  const status = `https://queue.fal.run/${app}/requests/r1/status`;
  const result = `https://queue.fal.run/${app}/requests/r1`;
  return fakeFetch([
    [`https://queue.fal.run/${endpoint}`, () => jsonResponse({ request_id: "r1", status_url: status, response_url: result })],
    [status, () => jsonResponse({ status: "COMPLETED" })],
    [result, () => jsonResponse(output)],
    ["https://cdn.fal/out.png", () => new Response(new Uint8Array(imageBytes))],
  ]);
}

async function input(category: "top" | "bottom" | "full" = "top") {
  return {
    person: { buffer: await makeImage(600, 800), mimeType: "image/jpeg" },
    garment: { buffer: await makeImage(400, 400), mimeType: "image/jpeg" },
    category,
  };
}

describe("FalProvider", () => {
  it("exposes the model's info", () => {
    const p = new FalProvider(fashn, new FalQueueClient({ apiKey: "k", fetch: fakeFetch([]).fn }));
    expect(p.id).toBe(fashn.id);
    expect(p.label).toBe(fashn.label);
    expect(p.description).toBe(fashn.description);
    expect(p.endpoint).toBe(fashn.endpoint);
    expect(p.estimatedCostUsd).toBe(fashn.estimatedCostUsd);
    expect(p.supportedCategories).toEqual(fashn.supportedCategories);
    expect(p.isMock).toBe(false);
  });

  it("sends both images as data URIs and returns the downloaded result", async () => {
    const png = await makeImage(300, 400, "png");
    const f = routesFor(fashn.endpoint, { images: [{ url: "https://cdn.fal/out.png" }] }, png);
    const p = new FalProvider(fashn, new FalQueueClient({ apiKey: "k", fetch: f.fn, sleep: async () => {} }));
    const out = await p.run(await input("bottom"));

    expect(out.image.equals(png)).toBe(true);
    expect(out.costUsd).toBe(fashn.estimatedCostUsd);

    const submit = f.calls[0].body as Record<string, string>;
    expect(submit.model_image.startsWith("data:image/jpeg;base64,")).toBe(true);
    expect(submit.garment_image.startsWith("data:image/jpeg;base64,")).toBe(true);
    expect(submit.category).toBe("bottoms");
  });

  it("works with models returning a single `image` object", async () => {
    const png = await makeImage(300, 400, "png");
    const f = routesFor(singleImageModel.endpoint, { image: { url: "https://cdn.fal/out.png" }, seed: 1, has_nsfw_concepts: false }, png);
    const p = new FalProvider(singleImageModel, new FalQueueClient({ apiKey: "k", fetch: f.fn, sleep: async () => {} }));
    const out = await p.run(await input("full"));
    expect(out.image.length).toBe(png.length);
    expect((f.calls[0].body as Record<string, string>).garment_type).toBe("full");
  });

  it("fails clearly when the output has no image", async () => {
    const f = routesFor(fashn.endpoint, { images: [] }, Buffer.alloc(0));
    const p = new FalProvider(fashn, new FalQueueClient({ apiKey: "k", fetch: f.fn, sleep: async () => {} }));
    await expect(p.run(await input())).rejects.toThrow(/no image URL/);
  });

  it("passes the abort signal through", async () => {
    const f = routesFor(fashn.endpoint, { images: [{ url: "https://cdn.fal/out.png" }] }, Buffer.from("x"));
    const p = new FalProvider(fashn, new FalQueueClient({ apiKey: "k", fetch: f.fn, sleep: async () => {} }));
    await expect(p.run({ ...(await input()), signal: AbortSignal.abort(new Error("gone")) })).rejects.toThrow("gone");
    expect(f.calls).toHaveLength(0);
  });
});

describe("ProviderRegistry", () => {
  it("lists providers in order", () => {
    const r = new ProviderRegistry([new FakeProvider("a"), new FakeProvider("b")]);
    expect(r.list().map((p) => p.id)).toEqual(["a", "b"]);
  });

  it("gets by id", () => {
    const a = new FakeProvider("a");
    const r = new ProviderRegistry([a]);
    expect(r.get("a")).toBe(a);
    expect(r.get("zzz")).toBeUndefined();
    expect(r.has("a")).toBe(true);
    expect(r.has("zzz")).toBe(false);
  });

  it("rejects duplicate ids", () => {
    expect(() => new ProviderRegistry([new FakeProvider("a"), new FakeProvider("a")])).toThrow(/Duplicate/);
  });

  it("can be empty", () => {
    expect(new ProviderRegistry([]).list()).toEqual([]);
  });
});

describe("createRegistry", () => {
  it("has only the mock without a key and with HF disabled", () => {
    const r = createRegistry({ falKey: null, enableHf: false });
    expect(r.list().map((p) => p.id)).toEqual(["mock"]);
    expect(r.get("mock")).toBeInstanceOf(MockProvider);
  });

  it("has mock + free HF spaces by default without a fal key", () => {
    const r = createRegistry({ falKey: null });
    expect(r.list().map((p) => p.id)).toEqual(["mock", ...HF_SPACES.map((s) => s.id)]);
    expect(r.list().some((p) => p instanceof FalProvider)).toBe(false);
  });

  it("adds every fal model when a key is set", () => {
    const r = createRegistry({ falKey: "k", enableHf: false });
    expect(r.list().map((p) => p.id)).toEqual(["mock", ...FAL_MODELS.map((m) => m.id)]);
    for (const m of FAL_MODELS) expect(r.get(m.id)).toBeInstanceOf(FalProvider);
  });

  it("orders providers: mock, free HF, paid fal", () => {
    const r = createRegistry({ falKey: "k" });
    expect(r.list().map((p) => p.id)).toEqual(["mock", ...HF_SPACES.map((s) => s.id), ...FAL_MODELS.map((m) => m.id)]);
  });

  it("all provider ids are unique across sources", () => {
    const ids = createRegistry({ falKey: "k" }).list().map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("passes the mock delay through", async () => {
    const r = createRegistry({ falKey: null, mockDelayMs: 0 });
    const t = Date.now();
    await r.get("mock")!.run(await input());
    expect(Date.now() - t).toBeLessThan(1000);
  });

  it("uses the injected fetch for fal providers", async () => {
    const png = await makeImage(300, 400, "png");
    const f = routesFor(fashn.endpoint, { images: [{ url: "https://cdn.fal/out.png" }] }, png);
    const r = createRegistry({ falKey: "my-key", fetch: f.fn });
    // Use a short poll: COMPLETED is returned on the first status call, so no sleep happens.
    await r.get("fal-fashn-v1.6")!.run(await input());
    expect(f.calls[0].headers.authorization).toBe("Key my-key");
  });
});

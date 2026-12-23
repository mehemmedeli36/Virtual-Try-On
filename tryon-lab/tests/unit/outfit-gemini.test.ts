import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { makeCollage } from "@/lib/outfit/collage";
import {
  explainGeminiError,
  GeminiError,
  parseJsonText,
  SdkGeminiGateway,
  type GenerateContentClient,
  type GenerateContentResult,
} from "@/lib/outfit/gemini";
import { makeImage } from "../helpers";

type Params = Parameters<GenerateContentClient["generateContent"]>[0];

function fakeClient(respond: (p: Params) => GenerateContentResult | Promise<GenerateContentResult>) {
  const calls: Params[] = [];
  const client: GenerateContentClient = {
    async generateContent(p) {
      calls.push(p);
      return respond(p);
    },
  };
  return { client, calls };
}

const img = (bytes: number[], mimeType = "image/jpeg") => ({ buffer: Buffer.from(bytes), mimeType });

describe("parseJsonText", () => {
  it("parses plain JSON", () => expect(parseJsonText('{"a":1}')).toEqual({ a: 1 }));
  it("strips a ```json fence", () => expect(parseJsonText('```json\n{"a":2}\n```')).toEqual({ a: 2 }));
  it("strips a bare ``` fence", () => expect(parseJsonText('```\n[1]\n```')).toEqual([1]));
  it("tolerates whitespace", () => expect(parseJsonText('  \n {"b":true} \n')).toEqual({ b: true }));
  it("throws a format error", () => {
    const err = (() => {
      try {
        parseJsonText("not json");
      } catch (e) {
        return e as GeminiError;
      }
    })();
    expect(err).toBeInstanceOf(GeminiError);
    expect(err?.kind).toBe("format");
  });
});

describe("explainGeminiError", () => {
  it.each([
    [{ status: 429, message: "RESOURCE_EXHAUSTED" }, "image", "quota", /billing/],
    [{ status: 429, message: "x" }, "text", "quota", /pulsuz limiti bitib/],
    [new Error("Quota exceeded for metric"), "text", "quota", /limit/],
    [new Error("API key not valid. Please pass a valid API key."), "text", "auth", /GEMINI_API_KEY yanlışdır/],
    [{ status: 400, message: "API_KEY_INVALID" }, "image", "auth", /GEMINI_API_KEY/],
    [new Error("User location is not supported for the API use."), "text", "region", /region/],
    [{ status: 403, message: "PERMISSION_DENIED" }, "text", "auth", /403/],
    [{ status: 404, message: "models/foo is not found" }, "image", "other", /Model tapılmadı/],
    [new Error("socket hang up"), "text", "other", /socket hang up/],
    [new TypeError("fetch failed"), "text", "other", /qoşulmaq alınmadı/],
    [new Error("getaddrinfo ENOTFOUND generativelanguage.googleapis.com"), "image", "other", /İnternet/],
    [new Error("connect ECONNREFUSED"), "text", "other", /qoşulmaq/],
  ] as const)("%j (%s) → %s", (err, what, kind, message) => {
    const e = explainGeminiError(err, what);
    expect(e).toBeInstanceOf(GeminiError);
    expect(e.kind).toBe(kind);
    expect(e.message).toMatch(message);
  });

  it("passes a GeminiError through", () => {
    const original = new GeminiError("x", "safety");
    expect(explainGeminiError(original, "text")).toBe(original);
  });

  it("truncates long messages", () => {
    expect(explainGeminiError(new Error("y".repeat(5000)), "text").message.length).toBeLessThan(400);
  });
});

describe("SdkGeminiGateway.generateJson", () => {
  it("sends images, text, instructions and the JSON schema", async () => {
    const f = fakeClient(() => ({ text: '{"ok":true}' }));
    const schema = { type: "object" };
    const signal = new AbortController().signal;
    const out = await new SdkGeminiGateway(f.client).generateJson({
      model: "m-lite",
      instructions: "be nice",
      text: "hello",
      images: [img([1, 2]), img([3], "image/png")],
      schema,
      signal,
    });
    expect(out).toEqual({ ok: true });
    const call = f.calls[0];
    expect(call.model).toBe("m-lite");
    expect(call.contents).toHaveLength(1);
    expect(call.contents[0].role).toBe("user");
    expect(call.contents[0].parts).toEqual([
      { inlineData: { mimeType: "image/jpeg", data: Buffer.from([1, 2]).toString("base64") } },
      { inlineData: { mimeType: "image/png", data: Buffer.from([3]).toString("base64") } },
      { text: "hello" },
    ]);
    expect(call.config).toMatchObject({
      systemInstruction: "be nice",
      responseMimeType: "application/json",
      responseJsonSchema: schema,
      abortSignal: signal,
    });
  });

  it("works without images or text", async () => {
    const f = fakeClient(() => ({ text: "[]" }));
    await new SdkGeminiGateway(f.client).generateJson({ model: "m", instructions: "i", schema: {} });
    expect(f.calls[0].contents[0].parts).toEqual([]);
  });

  it("falls back to candidate parts when .text is missing", async () => {
    const f = fakeClient(() => ({ candidates: [{ content: { parts: [{ text: '{"a"' }, { text: ":3}" }] } }] }));
    expect(await new SdkGeminiGateway(f.client).generateJson({ model: "m", instructions: "i", schema: {} })).toEqual({ a: 3 });
  });

  it("parses fenced JSON", async () => {
    const f = fakeClient(() => ({ text: '```json\n{"x":1}\n```' }));
    expect(await new SdkGeminiGateway(f.client).generateJson({ model: "m", instructions: "i", schema: {} })).toEqual({ x: 1 });
  });

  it("throws empty for no text", async () => {
    const f = fakeClient(() => ({ candidates: [{ content: { parts: [] } }] }));
    await expect(new SdkGeminiGateway(f.client).generateJson({ model: "m", instructions: "i", schema: {} })).rejects.toMatchObject({
      kind: "empty",
    });
  });

  it("throws safety for a blocked prompt", async () => {
    const f = fakeClient(() => ({ promptFeedback: { blockReason: "SAFETY" } }));
    await expect(new SdkGeminiGateway(f.client).generateJson({ model: "m", instructions: "i", schema: {} })).rejects.toMatchObject({
      kind: "safety",
    });
  });

  it("explains SDK errors", async () => {
    const f = fakeClient(() => {
      throw Object.assign(new Error("RESOURCE_EXHAUSTED"), { status: 429 });
    });
    await expect(new SdkGeminiGateway(f.client).generateJson({ model: "m", instructions: "i", schema: {} })).rejects.toMatchObject({
      kind: "quota",
    });
  });

  it("rethrows the original error when aborted", async () => {
    const c = new AbortController();
    c.abort();
    const original = new DOMException("aborted", "AbortError");
    const f = fakeClient(() => {
      throw original;
    });
    await expect(
      new SdkGeminiGateway(f.client).generateJson({ model: "m", instructions: "i", schema: {}, signal: c.signal }),
    ).rejects.toBe(original);
  });
});

describe("SdkGeminiGateway.generateImage", () => {
  const png = Buffer.from([137, 80, 78, 71]);
  const ok = (): GenerateContentResult => ({
    candidates: [
      {
        finishReason: "STOP",
        content: { parts: [{ text: "Here you go" }, { inlineData: { mimeType: "image/png", data: png.toString("base64") } }] },
      },
    ],
  });

  it("asks for an IMAGE response with images first, prompt last", async () => {
    const f = fakeClient(ok);
    const out = await new SdkGeminiGateway(f.client).generateImage({ model: "img", prompt: "dress", images: [img([1]), img([2])] });
    expect(out.equals(png)).toBe(true);
    const call = f.calls[0];
    expect(call.config).toMatchObject({ responseModalities: ["IMAGE"] });
    const parts = call.contents[0].parts;
    expect(parts).toHaveLength(3);
    expect(parts[2]).toEqual({ text: "dress" });
  });

  it("finds the image part among text parts", async () => {
    const f = fakeClient(ok);
    expect((await new SdkGeminiGateway(f.client).generateImage({ model: "img", prompt: "p", images: [] })).length).toBe(4);
  });

  it("accepts an image part without a mime type", async () => {
    const f = fakeClient(() => ({ candidates: [{ content: { parts: [{ inlineData: { data: png.toString("base64") } }] } }] }));
    expect((await new SdkGeminiGateway(f.client).generateImage({ model: "img", prompt: "p", images: [] })).equals(png)).toBe(true);
  });

  it("ignores non-image inline data", async () => {
    const f = fakeClient(() => ({ candidates: [{ content: { parts: [{ inlineData: { mimeType: "text/plain", data: "eA==" } }] } }] }));
    await expect(new SdkGeminiGateway(f.client).generateImage({ model: "img", prompt: "p", images: [] })).rejects.toMatchObject({
      kind: "empty",
    });
  });

  it("reports what the model said when it returns no image", async () => {
    const f = fakeClient(() => ({ candidates: [{ content: { parts: [{ text: "I cannot edit photos of real people." }] } }] }));
    await expect(new SdkGeminiGateway(f.client).generateImage({ model: "img", prompt: "p", images: [] })).rejects.toThrow(
      /I cannot edit photos/,
    );
  });

  it.each(["IMAGE_SAFETY", "PROHIBITED_CONTENT", "SAFETY", "IMAGE_PROHIBITED_CONTENT"])("throws safety for %s", async (reason) => {
    const f = fakeClient(() => ({ candidates: [{ finishReason: reason, content: { parts: [] } }] }));
    await expect(new SdkGeminiGateway(f.client).generateImage({ model: "img", prompt: "p", images: [] })).rejects.toMatchObject({
      kind: "safety",
    });
  });

  it("does not treat STOP or MAX_TOKENS as safety", async () => {
    for (const reason of ["STOP", "MAX_TOKENS"]) {
      const f = fakeClient(() => ({ candidates: [{ finishReason: reason, content: { parts: [] } }] }));
      await expect(new SdkGeminiGateway(f.client).generateImage({ model: "img", prompt: "p", images: [] })).rejects.toMatchObject({
        kind: "empty",
      });
    }
  });

  it("explains a missing billing (429) for images", async () => {
    const f = fakeClient(() => {
      throw Object.assign(new Error("RESOURCE_EXHAUSTED: limit: 0"), { status: 429 });
    });
    await expect(new SdkGeminiGateway(f.client).generateImage({ model: "img", prompt: "p", images: [] })).rejects.toThrow(/billing/);
  });
});

describe("makeCollage", () => {
  it("puts images in a grid with up to 3 columns", async () => {
    const tiles = await Promise.all([1, 2, 3, 4].map((i) => makeImage(300, 400, "jpeg", { r: i * 50, g: 0, b: 0 })));
    const out = await makeCollage(tiles, { cell: 100, gap: 10 });
    const meta = await sharp(out).metadata();
    expect(meta.format).toBe("jpeg");
    expect(meta.width).toBe(3 * 100 + 4 * 10);
    expect(meta.height).toBe(2 * 100 + 3 * 10);
  });

  it.each([
    [1, 1, 1],
    [2, 2, 1],
    [3, 3, 1],
    [5, 3, 2],
    [8, 3, 3],
  ])("%i images → %i columns × %i rows", async (n, cols, rows) => {
    const tiles = await Promise.all(Array.from({ length: n }, () => makeImage(260, 260)));
    const meta = await sharp(await makeCollage(tiles, { cell: 50, gap: 5 })).metadata();
    expect(meta.width).toBe(cols * 50 + (cols + 1) * 5);
    expect(meta.height).toBe(rows * 50 + (rows + 1) * 5);
  });

  it("respects maxColumns", async () => {
    const tiles = await Promise.all(Array.from({ length: 4 }, () => makeImage(260, 260)));
    const meta = await sharp(await makeCollage(tiles, { cell: 50, gap: 0, maxColumns: 2 })).metadata();
    expect([meta.width, meta.height]).toEqual([100, 100]);
  });

  it("keeps the background white around a wide item", async () => {
    const wide = await makeImage(800, 200, "jpeg", { r: 0, g: 0, b: 0 });
    const out = await makeCollage([wide], { cell: 100, gap: 0 });
    const { data, info } = await sharp(out).raw().toBuffer({ resolveWithObject: true });
    const px = (x: number, y: number) => data[(y * info.width + x) * info.channels];
    expect(px(50, 2)).toBeGreaterThan(240); // white padding above
    expect(px(50, 50)).toBeLessThan(30); // black item in the middle
  });

  it("throws for no images", async () => {
    await expect(makeCollage([])).rejects.toThrow(/at least one/);
  });
});

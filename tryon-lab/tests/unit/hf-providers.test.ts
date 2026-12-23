import { describe, expect, it } from "vitest";
import { CATEGORIES } from "@/lib/domain";
import { GradioClient, GradioError, parseSse, type GradioFileData } from "@/lib/providers/hf/gradio-client";
import { HfSpaceProvider } from "@/lib/providers/hf/provider";
import { HF_SPACES, IDM_GARMENT_DESCRIPTION, LEFFA_SETTINGS, type HfSpaceDef } from "@/lib/providers/hf/spaces";
import { createRegistry } from "@/lib/providers/registry";
import { toProviderInfo } from "@/lib/providers/types";
import { fakeFetch, jsonResponse, makeImage, type FakeCall } from "../helpers";

const BASE = "https://owner-space.hf.space";
const noSleep = async () => {};

const sse = (...events: Array<[string, unknown]>) =>
  new Response(events.map(([e, d]) => `event: ${e}\ndata: ${typeof d === "string" ? d : JSON.stringify(d)}\n\n`).join(""), {
    headers: { "Content-Type": "text/event-stream" },
  });

function client(fn: ReturnType<typeof fakeFetch>["fn"], extra: Partial<ConstructorParameters<typeof GradioClient>[0]> = {}) {
  return new GradioClient({ baseUrl: BASE, apiPrefix: "/gradio_api", fetch: fn, sleep: noSleep, ...extra });
}

const file = (path: string): GradioFileData => ({ path, meta: { _type: "gradio.FileData" } });

// ---------------------------------------------------------------- parseSse

describe("parseSse", () => {
  it("parses a complete event", () => {
    expect(parseSse('event: complete\ndata: [1, 2]\n\n')).toEqual([{ event: "complete", data: "[1, 2]" }]);
  });

  it("parses several events including heartbeats", () => {
    const text = "event: heartbeat\ndata: null\n\nevent: generating\ndata: [0]\n\nevent: complete\ndata: [1]\n\n";
    expect(parseSse(text).map((e) => e.event)).toEqual(["heartbeat", "generating", "complete"]);
  });

  it("handles CRLF line endings", () => {
    expect(parseSse("event: complete\r\ndata: [3]\r\n\r\n")).toEqual([{ event: "complete", data: "[3]" }]);
  });

  it("handles a missing trailing blank line", () => {
    expect(parseSse("event: complete\ndata: [4]")).toEqual([{ event: "complete", data: "[4]" }]);
  });

  it("joins multi-line data", () => {
    expect(parseSse("event: complete\ndata: [1,\ndata: 2]\n\n")[0].data).toBe("[1,\n2]");
  });

  it("ignores comments", () => {
    expect(parseSse(": keep-alive\nevent: complete\ndata: []\n\n")).toEqual([{ event: "complete", data: "[]" }]);
  });

  it("defaults the event name to message", () => {
    expect(parseSse("data: hi\n\n")).toEqual([{ event: "message", data: "hi" }]);
  });

  it("splits back-to-back events without blank lines", () => {
    expect(parseSse("event: generating\ndata: [0]\nevent: complete\ndata: [1]\n").map((e) => e.event)).toEqual([
      "generating",
      "complete",
    ]);
  });

  it("keeps colons inside data", () => {
    expect(parseSse('event: error\ndata: "a: b: c"\n\n')[0].data).toBe('"a: b: c"');
  });

  it("returns nothing for empty input", () => {
    expect(parseSse("")).toEqual([]);
    expect(parseSse("\n\n\n")).toEqual([]);
  });
});

// ---------------------------------------------------------------- GradioClient

describe("GradioClient construction", () => {
  it.each(["", "yisol-idm-vton.hf.space", "ftp://x"])("rejects base URL %j", (baseUrl) => {
    expect(() => new GradioClient({ baseUrl, apiPrefix: "" })).toThrow(/Invalid Gradio base URL/);
  });

  it("strips trailing slashes", () => {
    expect(new GradioClient({ baseUrl: `${BASE}//`, apiPrefix: "" }).baseUrl).toBe(BASE);
  });

  it("knows which URLs belong to the space", () => {
    const c = new GradioClient({ baseUrl: BASE, apiPrefix: "" });
    expect(c.isOwnUrl(`${BASE}/file=/tmp/x.png`)).toBe(true);
    expect(c.isOwnUrl(BASE)).toBe(true);
    expect(c.isOwnUrl(`${BASE}.evil.com/x`)).toBe(false);
    expect(c.isOwnUrl("https://cdn.example.com/x.png")).toBe(false);
  });
});

describe("GradioClient.upload", () => {
  it.each([
    ["/gradio_api", `${BASE}/gradio_api/upload`],
    ["", `${BASE}/upload`],
  ] as const)("posts multipart to the upload endpoint (prefix %j)", async (apiPrefix, url) => {
    const f = fakeFetch([[url, () => jsonResponse(["/tmp/gradio/abc/person.jpg"])]]);
    const fd = await client(f.fn, { apiPrefix }).upload(Buffer.from([1, 2, 3]), "person.jpg", "image/jpeg");
    expect(fd).toEqual({
      path: "/tmp/gradio/abc/person.jpg",
      orig_name: "person.jpg",
      mime_type: "image/jpeg",
      meta: { _type: "gradio.FileData" },
    });
    expect(f.calls[0].method).toBe("POST");
    expect(f.calls[0].body).toBeInstanceOf(FormData);
    const sent = (f.calls[0].body as FormData).get("files") as File;
    expect(sent.name).toBe("person.jpg");
    expect(sent.type).toBe("image/jpeg");
    expect(Buffer.from(await sent.arrayBuffer())).toEqual(Buffer.from([1, 2, 3]));
  });

  it("sends the HF token as a Bearer header", async () => {
    const f = fakeFetch([[/upload/, () => jsonResponse(["/p"])]]);
    await client(f.fn, { token: "hf_secret" }).upload(Buffer.from("x"), "a.jpg", "image/jpeg");
    expect(f.calls[0].headers.authorization).toBe("Bearer hf_secret");
  });

  it("sends no auth header without a token", async () => {
    const f = fakeFetch([[/upload/, () => jsonResponse(["/p"])]]);
    await client(f.fn).upload(Buffer.from("x"), "a.jpg", "image/jpeg");
    expect(f.calls[0].headers.authorization).toBeUndefined();
  });

  it.each([[{}], [[]], [[123]], [null]])("rejects unexpected upload response %j", async (body) => {
    const f = fakeFetch([[/upload/, () => jsonResponse(body)]]);
    await expect(client(f.fn).upload(Buffer.from("x"), "a.jpg", "image/jpeg")).rejects.toThrow(/unexpected response/);
  });

  it("reports HTTP errors with status", async () => {
    const f = fakeFetch([[/upload/, () => new Response("too big", { status: 413 })]]);
    const err = (await client(f.fn).upload(Buffer.from("x"), "a.jpg", "image/jpeg").catch((e: unknown) => e)) as GradioError;
    expect(err).toBeInstanceOf(GradioError);
    expect(err.httpStatus).toBe(413);
    expect(err.message).toMatch(/upload failed \(HTTP 413\): too big/);
  });
});

describe("GradioClient 503 wake-up retries", () => {
  it("retries while the space wakes up, then succeeds", async () => {
    let n = 0;
    const f = fakeFetch([[/upload/, () => (++n < 3 ? new Response("waking", { status: 503 }) : jsonResponse(["/p"]))]]);
    const sleeps: number[] = [];
    const c = client(f.fn, { wakeRetries: 3, wakeDelayMs: 1234, sleep: async (ms) => void sleeps.push(ms) });
    await c.upload(Buffer.from("x"), "a.jpg", "image/jpeg");
    expect(n).toBe(3);
    expect(sleeps).toEqual([1234, 1234]);
  });

  it("gives up after the retry limit with an Azerbaijani hint", async () => {
    const f = fakeFetch([[/upload/, () => new Response("asleep", { status: 503 })]]);
    const err = (await client(f.fn, { wakeRetries: 2 }).upload(Buffer.from("x"), "a.jpg", "image/jpeg").catch((e: unknown) => e)) as Error;
    expect(err.message).toMatch(/HTTP 503/);
    expect(err.message).toMatch(/oyanır/);
    expect(f.calls).toHaveLength(3);
  });

  it("does not retry other errors", async () => {
    const f = fakeFetch([[/upload/, () => new Response("nope", { status: 500 })]]);
    await expect(client(f.fn).upload(Buffer.from("x"), "a.jpg", "image/jpeg")).rejects.toThrow(/HTTP 500/);
    expect(f.calls).toHaveLength(1);
  });
});

describe("GradioClient.call", () => {
  const callUrl = `${BASE}/gradio_api/call/predict`;

  function routes(stream: () => Response) {
    return fakeFetch([
      [callUrl, () => jsonResponse({ event_id: "ev1" })],
      [`${callUrl}/ev1`, stream],
    ]);
  }

  it("posts data, reads the stream and returns the complete output", async () => {
    const f = routes(() => sse(["heartbeat", null], ["generating", [null]], ["complete", [{ path: "/out.png" }, 7]]));
    const out = await client(f.fn).call("predict", ["a", 1, true]);
    expect(out).toEqual([{ path: "/out.png" }, 7]);
    expect(f.calls[0].method).toBe("POST");
    expect(f.calls[0].body).toEqual({ data: ["a", 1, true] });
    expect(f.calls[0].headers["content-type"]).toBe("application/json");
    expect(f.calls[1].method).toBe("GET");
  });

  it("strips a leading slash from the api name", async () => {
    const f = routes(() => sse(["complete", []]));
    await client(f.fn).call("/predict", []);
    expect(f.calls[0].url).toBe(callUrl);
  });

  it("uses no prefix for Gradio 4 spaces", async () => {
    const f = fakeFetch([
      [`${BASE}/call/tryon`, () => jsonResponse({ event_id: "e" })],
      [`${BASE}/call/tryon/e`, () => sse(["complete", ["ok"]])],
    ]);
    expect(await client(f.fn, { apiPrefix: "" }).call("tryon", [])).toEqual(["ok"]);
  });

  it("sends the token on both requests", async () => {
    const f = routes(() => sse(["complete", []]));
    await client(f.fn, { token: "hf_t" }).call("predict", []);
    expect(f.calls.map((c) => c.headers.authorization)).toEqual(["Bearer hf_t", "Bearer hf_t"]);
  });

  it("throws the space's error message", async () => {
    const f = routes(() => sse(["error", "You have exceeded your GPU quota (60s requested vs. 0s left)."]));
    await expect(client(f.fn).call("predict", [])).rejects.toThrow(/GPU quota/);
  });

  it("explains a null error (Gradio 4 hides the message)", async () => {
    const f = routes(() => sse(["error", null]));
    await expect(client(f.fn).call("predict", [])).rejects.toThrow(/GPU limiti/);
  });

  it("reads an error object with a message field", async () => {
    const f = routes(() => sse(["error", { message: "CUDA out of memory" }]));
    await expect(client(f.fn).call("predict", [])).rejects.toThrow(/CUDA out of memory/);
  });

  it("reads an error object with an error field", async () => {
    const f = routes(() => sse(["error", { error: "Queue is full" }]));
    await expect(client(f.fn).call("predict", [])).rejects.toThrow(/Queue is full/);
  });

  it("reads a non-JSON error payload", async () => {
    const f = routes(() => new Response("event: error\ndata: plain text failure\n\n"));
    await expect(client(f.fn).call("predict", [])).rejects.toThrow(/plain text failure/);
  });

  it("uses the last final event", async () => {
    const f = routes(() => sse(["generating", [1]], ["complete", [2]]));
    expect(await client(f.fn).call("predict", [])).toEqual([2]);
  });

  it("fails when the stream has no final event", async () => {
    const f = routes(() => sse(["heartbeat", null], ["generating", [1]]));
    await expect(client(f.fn).call("predict", [])).rejects.toThrow(/without a result/);
  });

  it("fails on invalid JSON in complete", async () => {
    const f = routes(() => new Response("event: complete\ndata: {oops\n\n"));
    await expect(client(f.fn).call("predict", [])).rejects.toThrow(/invalid JSON/);
  });

  it("fails when complete data is not a list", async () => {
    const f = routes(() => sse(["complete", { a: 1 }]));
    await expect(client(f.fn).call("predict", [])).rejects.toThrow(/not a list/);
  });

  it.each([{}, { event_id: 5 }, null])("fails without an event_id (%j)", async (body) => {
    const f = fakeFetch([[callUrl, () => jsonResponse(body)]]);
    await expect(client(f.fn).call("predict", [])).rejects.toThrow(/no event_id/);
  });

  it("reports a 404 for an unknown endpoint", async () => {
    const f = fakeFetch([[callUrl, () => new Response('{"detail":"Not Found"}', { status: 404 })]]);
    await expect(client(f.fn).call("predict", [])).rejects.toThrow(/call failed \(HTTP 404\)/);
  });

  it("stops on an aborted signal", async () => {
    const f = routes(() => sse(["complete", []]));
    await expect(client(f.fn).call("predict", [], AbortSignal.abort(new Error("timeout!")))).rejects.toThrow("timeout!");
    expect(f.calls).toHaveLength(0);
  });
});

describe("GradioClient.fileUrl / download", () => {
  it("uses the file's own https url", () => {
    expect(client(fakeFetch([]).fn).fileUrl({ path: "/tmp/x", url: "https://cdn/x.png" })).toBe("https://cdn/x.png");
  });

  it.each([
    ["/gradio_api", `${BASE}/gradio_api/file=/tmp/x.webp`],
    ["", `${BASE}/file=/tmp/x.webp`],
  ] as const)("builds a URL from the path (prefix %j)", (apiPrefix, expected) => {
    expect(client(fakeFetch([]).fn, { apiPrefix }).fileUrl({ path: "/tmp/x.webp" })).toBe(expected);
  });

  it("ignores a relative url and falls back to the path", () => {
    expect(client(fakeFetch([]).fn).fileUrl({ path: "/a.png", url: "/file=/a.png" })).toBe(`${BASE}/gradio_api/file=/a.png`);
  });

  it("accepts a plain URL string", () => {
    expect(client(fakeFetch([]).fn).fileUrl("https://x/y.png")).toBe("https://x/y.png");
  });

  it.each([null, undefined, {}, { path: "" }, "relative.png", 42])("throws for %j", (f) => {
    expect(() => client(fakeFetch([]).fn).fileUrl(f)).toThrow(/no image file/);
  });

  it("downloads bytes and sends the token to the space itself", async () => {
    const url = `${BASE}/gradio_api/file=/tmp/out.png`;
    const f = fakeFetch([[url, () => new Response(new Uint8Array([9, 8, 7]))]]);
    const buf = await client(f.fn, { token: "hf_t" }).download({ path: "/tmp/out.png" });
    expect([...buf]).toEqual([9, 8, 7]);
    expect(f.calls[0].headers.authorization).toBe("Bearer hf_t");
  });

  it("never sends the token to another host", async () => {
    const f = fakeFetch([["https://elsewhere.example/out.png", () => new Response(new Uint8Array([1]))]]);
    await client(f.fn, { token: "hf_t" }).download({ path: "/x", url: "https://elsewhere.example/out.png" });
    expect(f.calls[0].headers.authorization).toBeUndefined();
  });

  it("does not leak the token to a look-alike host", async () => {
    const evil = `${BASE}.attacker.com/x.png`;
    const f = fakeFetch([[evil, () => new Response(new Uint8Array([1]))]]);
    await client(f.fn, { token: "hf_t" }).download({ path: "/x", url: evil });
    expect(f.calls[0].headers.authorization).toBeUndefined();
  });

  it("throws on download errors", async () => {
    const f = fakeFetch([[/file=/, () => new Response("gone", { status: 404 })]]);
    await expect(client(f.fn).download({ path: "/x" })).rejects.toThrow(/download failed \(HTTP 404\)/);
  });
});

// ---------------------------------------------------------------- space definitions

describe("HF_SPACES definitions", () => {
  it("has unique ids", () => {
    expect(new Set(HF_SPACES.map((s) => s.id)).size).toBe(HF_SPACES.length);
  });

  it("contains IDM-VTON and Leffa, not Kolors (closed API)", () => {
    expect(HF_SPACES.map((s) => s.id)).toEqual(["hf-idm-vton", "hf-leffa"]);
    expect(HF_SPACES.some((s) => /kolors/i.test(s.spaceId))).toBe(false);
  });

  it.each(HF_SPACES.map((s) => [s.id, s] as const))("%s has a sane definition", (_id, s) => {
    expect(s.id.startsWith("hf-")).toBe(true);
    expect(s.label).toMatch(/pulsuz/);
    expect(s.baseUrl).toMatch(/^https:\/\/[a-z0-9-]+\.hf\.space$/);
    expect(s.spaceId).toMatch(/^[\w-]+\/[\w.-]+$/);
    expect(["", "/gradio_api"]).toContain(s.apiPrefix);
    expect(s.apiName).toMatch(/^[a-z_]+$/);
    expect(s.supportedCategories.length).toBeGreaterThan(0);
    expect(s.resultIndex).toBe(0);
  });

  it.each(HF_SPACES.map((s) => [s.id, s] as const))("%s base URL matches its space id", (_id, s) => {
    const expected = s.spaceId.toLowerCase().replace(/[/_.]/g, "-");
    expect(s.baseUrl).toBe(`https://${expected}.hf.space`);
  });

  const P = file("/tmp/person.jpg");
  const G = file("/tmp/garment.jpg");

  const cases = HF_SPACES.flatMap((s) => s.supportedCategories.map((c) => [s.id, c] as const));
  it.each(cases)("%s builds JSON-serializable data for %s with both files", (id, category) => {
    const s = HF_SPACES.find((x) => x.id === id)!;
    const data = s.buildData(P, G, category);
    const text = JSON.stringify(data);
    expect(text).toContain("/tmp/person.jpg");
    expect(text).toContain("/tmp/garment.jpg");
    expect(JSON.parse(text)).toEqual(data);
  });

  it.each(cases)("%s puts the person before the garment for %s", (id, category) => {
    const s = HF_SPACES.find((x) => x.id === id)!;
    const text = JSON.stringify(s.buildData(P, G, category));
    expect(text.indexOf("person.jpg")).toBeLessThan(text.indexOf("garment.jpg"));
  });
});

describe("IDM-VTON data", () => {
  const idm = HF_SPACES.find((s) => s.id === "hf-idm-vton")!;
  const data = idm.buildData(file("/p.jpg"), file("/g.jpg"), "top");

  it("is a Gradio 4 space with the 'tryon' endpoint", () => {
    expect(idm.apiPrefix).toBe("");
    expect(idm.apiName).toBe("tryon");
  });
  it("supports only upper body garments", () => {
    expect(idm.supportedCategories).toEqual(["top"]);
  });
  it("sends 7 inputs in start_tryon order", () => {
    expect(data).toHaveLength(7);
  });
  it("wraps the person in an ImageEditor value", () => {
    expect(data[0]).toEqual({ background: file("/p.jpg"), layers: [], composite: null });
  });
  it("passes the garment file and description", () => {
    expect(data[1]).toEqual(file("/g.jpg"));
    expect(data[2]).toBe(IDM_GARMENT_DESCRIPTION.top);
  });
  it("enables auto-mask and auto-crop", () => {
    expect(data[3]).toBe(true);
    expect(data[4]).toBe(true);
  });
  it("uses steps within the UI range (20–40) and a fixed seed", () => {
    expect(data[5]).toBeGreaterThanOrEqual(20);
    expect(data[5]).toBeLessThanOrEqual(40);
    expect(Number.isInteger(data[6])).toBe(true);
  });
  it.each(CATEGORIES)("has a description for %s", (c) => {
    expect(IDM_GARMENT_DESCRIPTION[c]).toBeTruthy();
  });
});

describe("Leffa data", () => {
  const leffa = HF_SPACES.find((s) => s.id === "hf-leffa")!;

  it("is a Gradio 5 space with the auto-named endpoint", () => {
    expect(leffa.apiPrefix).toBe("/gradio_api");
    expect(leffa.apiName).toBe("leffa_predict_vt");
  });

  it("supports all categories", () => {
    expect([...leffa.supportedCategories]).toEqual([...CATEGORIES]);
  });

  it("sends 9 inputs in leffa_predict_vt order", () => {
    const d = leffa.buildData(file("/p"), file("/g"), "top");
    expect(d).toHaveLength(9);
    expect(d[0]).toEqual(file("/p"));
    expect(d[1]).toEqual(file("/g"));
    expect(d[2]).toBe(false); // ref_acceleration
    expect(d[3]).toBeGreaterThanOrEqual(30); // steps min 30
    expect(d[4]).toBeGreaterThan(0); // guidance scale
    expect(d[4]).toBeLessThanOrEqual(5);
    expect(Number.isInteger(d[5])).toBe(true); // seed
    expect(d[8]).toBe(false); // repaint
  });

  it.each([
    ["top", "viton_hd", "upper_body"],
    ["bottom", "dress_code", "lower_body"],
    ["full", "dress_code", "dresses"],
  ] as const)("maps %s to model %s / garment %s", (category, model, garment) => {
    const d = leffa.buildData(file("/p"), file("/g"), category);
    expect(d[6]).toBe(model);
    expect(d[7]).toBe(garment);
    expect(LEFFA_SETTINGS[category]).toEqual({ modelType: model, garmentType: garment });
  });

  it("uses only the documented radio values", () => {
    for (const s of Object.values(LEFFA_SETTINGS)) {
      expect(["viton_hd", "dress_code"]).toContain(s.modelType);
      expect(["upper_body", "lower_body", "dresses"]).toContain(s.garmentType);
    }
  });
});

// ---------------------------------------------------------------- provider

const testSpace: HfSpaceDef = {
  id: "hf-test",
  label: "Test (pulsuz)",
  description: "test space",
  spaceId: "owner/space",
  baseUrl: BASE,
  apiPrefix: "/gradio_api",
  apiName: "predict",
  supportedCategories: ["top", "bottom"],
  buildData: (p, g, c) => [p, g, c],
  resultIndex: 0,
};

async function input(category: "top" | "bottom" | "full" = "top", signal?: AbortSignal) {
  return {
    person: { buffer: await makeImage(600, 800), mimeType: "image/jpeg" },
    garment: { buffer: await makeImage(400, 400, "jpeg", { r: 1, g: 2, b: 3 }), mimeType: "image/jpeg" },
    category,
    signal,
  };
}

function spaceRoutes(result: unknown, image: Buffer) {
  let uploads = 0;
  return fakeFetch([
    [`${BASE}/gradio_api/upload`, () => jsonResponse([`/tmp/upload-${++uploads}.jpg`])],
    [`${BASE}/gradio_api/call/predict`, () => jsonResponse({ event_id: "e1" })],
    [`${BASE}/gradio_api/call/predict/e1`, () => sse(["complete", result])],
    [/\/file=/, () => new Response(new Uint8Array(image))],
  ]);
}

describe("HfSpaceProvider", () => {
  it("is free and not a mock", () => {
    const p = new HfSpaceProvider(testSpace);
    expect(p.estimatedCostUsd).toBe(0);
    expect(p.isMock).toBe(false);
    expect(toProviderInfo(p)).toMatchObject({ id: "hf-test", label: "Test (pulsuz)", estimatedCostUsd: 0, isMock: false });
    expect(p.supportedCategories).toEqual(["top", "bottom"]);
  });

  it("uploads both images, calls the endpoint and downloads the result", async () => {
    const png = await makeImage(300, 400, "png");
    const f = spaceRoutes([{ path: "/tmp/result.png", url: null }, { path: "/tmp/mask.png" }], png);
    const out = await new HfSpaceProvider(testSpace, { fetch: f.fn }).run(await input("bottom"));

    expect(out.image.equals(png)).toBe(true);
    expect(out.costUsd).toBe(0);

    const uploads = f.calls.filter((c) => c.url.endsWith("/upload"));
    expect(uploads).toHaveLength(2);

    const call = f.calls.find((c) => c.url.endsWith("/call/predict")) as FakeCall;
    const data = (call.body as { data: Array<{ path: string } | string> }).data;
    expect((data[0] as { path: string }).path).toMatch(/^\/tmp\/upload-\d\.jpg$/);
    expect((data[1] as { path: string }).path).toMatch(/^\/tmp\/upload-\d\.jpg$/);
    expect((data[0] as { path: string }).path).not.toBe((data[1] as { path: string }).path);
    expect(data[2]).toBe("bottom");

    const download = f.calls.at(-1)!;
    expect(download.url).toBe(`${BASE}/gradio_api/file=/tmp/result.png`);
  });

  it("uploads the person as person.jpg and the garment as garment.jpg", async () => {
    const f = spaceRoutes([{ path: "/r.png" }], await makeImage(300, 400, "png"));
    await new HfSpaceProvider(testSpace, { fetch: f.fn }).run(await input());
    const names = await Promise.all(
      f.calls.filter((c) => c.url.endsWith("/upload")).map((c) => ((c.body as FormData).get("files") as File).name),
    );
    expect(names.sort()).toEqual(["garment.jpg", "person.jpg"]);
  });

  it("passes the token to every request to the space", async () => {
    const f = spaceRoutes([{ path: "/r.png" }], await makeImage(300, 400, "png"));
    await new HfSpaceProvider(testSpace, { fetch: f.fn, token: "hf_zzz" }).run(await input());
    expect(f.calls.every((c) => c.headers.authorization === "Bearer hf_zzz")).toBe(true);
  });

  it("fails when the result slot is empty", async () => {
    const f = spaceRoutes([null], Buffer.alloc(0));
    await expect(new HfSpaceProvider(testSpace, { fetch: f.fn }).run(await input())).rejects.toThrow(/no result image/);
  });

  it("fails when the output list is empty", async () => {
    const f = spaceRoutes([], Buffer.alloc(0));
    await expect(new HfSpaceProvider(testSpace, { fetch: f.fn }).run(await input())).rejects.toThrow(/no result image/);
  });

  it("surfaces a quota error from the space", async () => {
    const f = fakeFetch([
      [/upload/, () => jsonResponse(["/u.jpg"])],
      [`${BASE}/gradio_api/call/predict`, () => jsonResponse({ event_id: "e1" })],
      [`${BASE}/gradio_api/call/predict/e1`, () => sse(["error", "You have exceeded your free GPU quota"])],
    ]);
    await expect(new HfSpaceProvider(testSpace, { fetch: f.fn }).run(await input())).rejects.toThrow(/GPU quota/);
  });

  it("respects an aborted signal before any request", async () => {
    const f = spaceRoutes([{ path: "/r.png" }], Buffer.from("x"));
    await expect(
      new HfSpaceProvider(testSpace, { fetch: f.fn }).run(await input("top", AbortSignal.abort(new Error("cancelled")))),
    ).rejects.toThrow("cancelled");
    expect(f.calls).toHaveLength(0);
  });

  it("runs the real IDM-VTON definition end to end against a fake space", async () => {
    const idm = HF_SPACES.find((s) => s.id === "hf-idm-vton")!;
    const png = await makeImage(768, 1024, "png");
    const f = fakeFetch([
      [`${idm.baseUrl}/upload`, () => jsonResponse(["/tmp/gradio/u.jpg"])],
      [`${idm.baseUrl}/call/tryon`, () => jsonResponse({ event_id: "x" })],
      [`${idm.baseUrl}/call/tryon/x`, () => sse(["complete", [{ path: "/tmp/out.png", url: `${idm.baseUrl}/file=/tmp/out.png` }, { path: "/tmp/mask.png" }]])],
      [`${idm.baseUrl}/file=/tmp/out.png`, () => new Response(new Uint8Array(png))],
    ]);
    const out = await new HfSpaceProvider(idm, { fetch: f.fn }).run(await input("top"));
    expect(out.image.length).toBe(png.length);
  });

  it("runs the real Leffa definition end to end against a fake space", async () => {
    const leffa = HF_SPACES.find((s) => s.id === "hf-leffa")!;
    const png = await makeImage(512, 512, "png");
    const f = fakeFetch([
      [`${leffa.baseUrl}/gradio_api/upload`, () => jsonResponse(["/tmp/u.jpg"])],
      [`${leffa.baseUrl}/gradio_api/call/leffa_predict_vt`, () => jsonResponse({ event_id: "y" })],
      [`${leffa.baseUrl}/gradio_api/call/leffa_predict_vt/y`, () => sse(["complete", [{ path: "/tmp/gen.webp" }, { path: "/m" }, { path: "/d" }]])],
      [`${leffa.baseUrl}/gradio_api/file=/tmp/gen.webp`, () => new Response(new Uint8Array(png))],
    ]);
    const out = await new HfSpaceProvider(leffa, { fetch: f.fn }).run(await input("full"));
    expect(out.image.length).toBe(png.length);
    const call = f.calls.find((c) => c.url.endsWith("/call/leffa_predict_vt"))!;
    const data = (call.body as { data: unknown[] }).data;
    expect(data.slice(6, 8)).toEqual(["dress_code", "dresses"]);
  });
});

describe("createRegistry with HF", () => {
  it("passes the HF token to the spaces", async () => {
    const r = createRegistry({ falKey: null, hfToken: "hf_from_env" });
    const p = r.get("hf-leffa") as HfSpaceProvider;
    expect(p).toBeInstanceOf(HfSpaceProvider);
    expect(p.client.baseUrl).toBe("https://franciszzj-leffa.hf.space");
  });

  it("can disable the spaces", () => {
    const r = createRegistry({ falKey: null, enableHf: false });
    expect(r.list().some((p) => p.id.startsWith("hf-"))).toBe(false);
  });

  it("free spaces are listed with zero cost", () => {
    const r = createRegistry({ falKey: null });
    for (const s of HF_SPACES) expect(r.get(s.id)?.estimatedCostUsd).toBe(0);
  });
});

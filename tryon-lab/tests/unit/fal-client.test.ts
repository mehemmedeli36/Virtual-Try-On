import { describe, expect, it } from "vitest";
import { FalError, FalQueueClient } from "@/lib/providers/fal/client";
import { fakeFetch, jsonResponse } from "../helpers";

const BASE = "https://queue.fal.run";
const STATUS = `${BASE}/fal-ai/fashn/requests/req-1/status`;
const RESULT = `${BASE}/fal-ai/fashn/requests/req-1`;
const SUBMITTED = { request_id: "req-1", status_url: STATUS, response_url: RESULT, cancel_url: `${RESULT}/cancel`, queue_position: 0 };

const noSleep = async () => {};

function client(fn: ReturnType<typeof fakeFetch>["fn"], extra: Partial<ConstructorParameters<typeof FalQueueClient>[0]> = {}) {
  return new FalQueueClient({ apiKey: "secret", fetch: fn, sleep: noSleep, ...extra });
}

/** Routes for a request that goes IN_QUEUE → IN_PROGRESS → COMPLETED. */
function happyRoutes(output: unknown = { images: [{ url: "https://cdn/x.jpg" }] }) {
  const statuses = ["IN_QUEUE", "IN_PROGRESS", "COMPLETED"];
  let i = 0;
  return fakeFetch([
    [`${BASE}/fal-ai/fashn/tryon/v1.6`, () => jsonResponse(SUBMITTED)],
    [STATUS, () => jsonResponse({ status: statuses[Math.min(i++, statuses.length - 1)] })],
    [RESULT, () => jsonResponse(output)],
  ]);
}

describe("FalQueueClient construction", () => {
  it("requires an API key", () => {
    expect(() => new FalQueueClient({ apiKey: "" })).toThrow(/FAL_KEY/);
  });
});

describe("FalQueueClient.submit", () => {
  it("POSTs JSON to queue.fal.run/<endpoint> with the Key header", async () => {
    const f = happyRoutes();
    const sub = await client(f.fn).submit("fal-ai/fashn/tryon/v1.6", { a: 1 });
    expect(sub).toEqual({ requestId: "req-1", statusUrl: STATUS, responseUrl: RESULT });
    const call = f.calls[0];
    expect(call.method).toBe("POST");
    expect(call.url).toBe(`${BASE}/fal-ai/fashn/tryon/v1.6`);
    expect(call.headers.authorization).toBe("Key secret");
    expect(call.headers["content-type"]).toBe("application/json");
    expect(call.body).toEqual({ a: 1 });
  });

  it("strips slashes around the endpoint", async () => {
    const f = happyRoutes();
    await client(f.fn).submit("/fal-ai/fashn/tryon/v1.6/", {});
    expect(f.calls[0].url).toBe(`${BASE}/fal-ai/fashn/tryon/v1.6`);
  });

  it("supports a custom base URL with a trailing slash", async () => {
    const f = fakeFetch([[/^https:\/\/proxy\.local\/m$/, () => jsonResponse(SUBMITTED)]]);
    await client(f.fn, { baseUrl: "https://proxy.local/" }).submit("m", {});
    expect(f.calls[0].url).toBe("https://proxy.local/m");
  });

  it("throws FalError with HTTP status and validation detail on 422", async () => {
    const f = fakeFetch([
      [/.*/, () => jsonResponse({ detail: [{ loc: ["body", "category"], msg: "invalid enum" }] }, 422)],
    ]);
    const err = await client(f.fn).submit("m", {}).catch((e) => e);
    expect(err).toBeInstanceOf(FalError);
    expect(err.httpStatus).toBe(422);
    expect(err.message).toContain("HTTP 422");
    expect(err.message).toContain("body.category: invalid enum");
  });

  it("includes a string detail on 401", async () => {
    const f = fakeFetch([[/.*/, () => jsonResponse({ detail: "Invalid API key" }, 401)]]);
    await expect(client(f.fn).submit("m", {})).rejects.toThrow(/401.*Invalid API key/);
  });

  it("handles a non-JSON error body", async () => {
    const f = fakeFetch([[/.*/, () => new Response("<html>Bad Gateway</html>", { status: 502 })]]);
    await expect(client(f.fn).submit("m", {})).rejects.toThrow(/502.*Bad Gateway/);
  });

  it("truncates huge error bodies", async () => {
    const f = fakeFetch([[/.*/, () => new Response("x".repeat(10_000), { status: 500 })]]);
    const err = await client(f.fn).submit("m", {}).catch((e) => e);
    expect(err.message.length).toBeLessThan(700);
  });

  it("handles an empty error body", async () => {
    const f = fakeFetch([[/.*/, () => new Response("", { status: 500 })]]);
    await expect(client(f.fn).submit("m", {})).rejects.toThrow("fal submit failed (HTTP 500)");
  });

  it("handles an object detail", async () => {
    const f = fakeFetch([[/.*/, () => jsonResponse({ detail: { reason: "quota" } }, 429)]]);
    await expect(client(f.fn).submit("m", {})).rejects.toThrow(/quota/);
  });

  it.each([{}, { request_id: "x" }, { request_id: "x", status_url: "s" }, null])(
    "rejects an incomplete submit response %j",
    async (body) => {
      const f = fakeFetch([[/.*/, () => jsonResponse(body)]]);
      await expect(client(f.fn).submit("m", {})).rejects.toThrow(/unexpected response/);
    },
  );

  it("propagates network errors", async () => {
    const fn = async () => {
      throw new TypeError("fetch failed");
    };
    await expect(client(fn).submit("m", {})).rejects.toThrow("fetch failed");
  });
});

describe("FalQueueClient.status", () => {
  const sub = { requestId: "req-1", statusUrl: STATUS, responseUrl: RESULT };

  it.each(["IN_QUEUE", "IN_PROGRESS", "COMPLETED"])("parses %s", async (status) => {
    const f = fakeFetch([[STATUS, () => jsonResponse({ status })]]);
    expect((await client(f.fn).status(sub)).status).toBe(status);
  });

  it("uses GET with auth on the status URL", async () => {
    const f = fakeFetch([[STATUS, () => jsonResponse({ status: "IN_QUEUE" })]]);
    await client(f.fn).status(sub);
    expect(f.calls[0].method).toBe("GET");
    expect(f.calls[0].headers.authorization).toBe("Key secret");
  });

  it("rejects an unknown status", async () => {
    const f = fakeFetch([[STATUS, () => jsonResponse({ status: "WEIRD" })]]);
    await expect(client(f.fn).status(sub)).rejects.toThrow(/unknown status/);
  });

  it("reports error and error_type of a failed COMPLETED request", async () => {
    const f = fakeFetch([[STATUS, () => jsonResponse({ status: "COMPLETED", error: "NSFW content", error_type: "content_policy" })]]);
    expect(await client(f.fn).status(sub)).toEqual({ status: "COMPLETED", error: "content_policy: NSFW content" });
  });
});

describe("FalQueueClient.run", () => {
  it("submits, polls until COMPLETED and returns the output", async () => {
    const f = happyRoutes({ images: [{ url: "https://cdn/out.jpg" }] });
    const out = await client(f.fn).run("fal-ai/fashn/tryon/v1.6", { x: 1 });
    expect(out).toEqual({ images: [{ url: "https://cdn/out.jpg" }] });
    const statusCalls = f.calls.filter((c) => c.url === STATUS);
    expect(statusCalls).toHaveLength(3);
    expect(f.calls.at(-1)?.url).toBe(RESULT);
  });

  it("sleeps between polls with the configured interval", async () => {
    const f = happyRoutes();
    const sleeps: number[] = [];
    await client(f.fn, { pollIntervalMs: 777, sleep: async (ms) => void sleeps.push(ms) }).run("fal-ai/fashn/tryon/v1.6", {});
    expect(sleeps).toEqual([777, 777]);
  });

  it("throws when the request completes with an error and does not fetch the result", async () => {
    const f = fakeFetch([
      [/tryon/, () => jsonResponse({ ...SUBMITTED })],
      [STATUS, () => jsonResponse({ status: "COMPLETED", error: "out of memory" })],
    ]);
    await expect(client(f.fn).run("fal-ai/fashn/tryon/v1.6", {})).rejects.toThrow(/out of memory/);
    expect(f.calls.some((c) => c.url === RESULT)).toBe(false);
  });

  it("throws when the result request fails", async () => {
    const f = fakeFetch([
      [/tryon/, () => jsonResponse(SUBMITTED)],
      [STATUS, () => jsonResponse({ status: "COMPLETED" })],
      [RESULT, () => jsonResponse({ detail: "boom" }, 500)],
    ]);
    await expect(client(f.fn).run("fal-ai/fashn/tryon/v1.6", {})).rejects.toThrow(/result failed.*boom/);
  });

  it("stops polling when the signal aborts", async () => {
    const controller = new AbortController();
    let polls = 0;
    const f = fakeFetch([
      [/tryon/, () => jsonResponse(SUBMITTED)],
      [
        STATUS,
        () => {
          polls++;
          if (polls === 3) controller.abort(new DOMException("timeout", "TimeoutError"));
          return jsonResponse({ status: "IN_PROGRESS" });
        },
      ],
    ]);
    const err = (await client(f.fn).run("fal-ai/fashn/tryon/v1.6", {}, controller.signal).catch((e: unknown) => e)) as Error;
    expect(err.name).toBe("TimeoutError");
    expect(polls).toBe(3);
  });

  it("uses the URLs returned by submit, not ones it builds itself", async () => {
    const custom = { request_id: "r", status_url: "https://other/status", response_url: "https://other/result" };
    const f = fakeFetch([
      [/queue\.fal\.run/, () => jsonResponse(custom)],
      ["https://other/status", () => jsonResponse({ status: "COMPLETED" })],
      ["https://other/result", () => jsonResponse({ ok: true })],
    ]);
    expect(await client(f.fn).run("any/model", {})).toEqual({ ok: true });
  });
});

describe("FalQueueClient.download", () => {
  it("downloads an https URL without the auth header", async () => {
    const f = fakeFetch([["https://cdn/x.jpg", () => new Response(new Uint8Array([1, 2, 3]))]]);
    const buf = await client(f.fn).download("https://cdn/x.jpg");
    expect([...buf]).toEqual([1, 2, 3]);
    expect(f.calls[0].headers.authorization).toBeUndefined();
  });

  it("decodes a data URI without any request", async () => {
    const f = fakeFetch([]);
    const buf = await client(f.fn).download(`data:image/png;base64,${Buffer.from([7, 8]).toString("base64")}`);
    expect([...buf]).toEqual([7, 8]);
    expect(f.calls).toHaveLength(0);
  });

  it("throws on HTTP errors", async () => {
    const f = fakeFetch([["https://cdn/x.jpg", () => new Response("no", { status: 404 })]]);
    await expect(client(f.fn).download("https://cdn/x.jpg")).rejects.toThrow(/HTTP 404/);
  });

  it.each(["ftp://x/y.jpg", "file:///etc/passwd", "javascript:alert(1)", "/relative.jpg"])(
    "refuses unsupported URL %s",
    async (url) => {
      await expect(client(fakeFetch([]).fn).download(url)).rejects.toThrow(/Unsupported output URL/);
    },
  );
});

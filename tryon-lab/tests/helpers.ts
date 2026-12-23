import sharp from "sharp";
import type { Category } from "@/lib/domain";
import { CATEGORIES } from "@/lib/domain";
import { ProviderRegistry } from "@/lib/providers/registry";
import type { TryOnInput, TryOnOutput, TryOnProvider } from "@/lib/providers/types";
import { MemoryRepository } from "@/lib/repo/memory";
import { TryOnService } from "@/lib/services/tryon-service";
import { MemoryStorage } from "@/lib/storage/storage";
import { createHandlers } from "@/server/handlers";
import type { GeminiGateway } from "@/lib/outfit/gemini";
import { OutfitService } from "@/lib/outfit/outfit-service";
import type { InputImage } from "@/lib/providers/types";

export type Format = "jpeg" | "png" | "webp" | "gif" | "tiff";

export async function makeImage(
  width = 600,
  height = 800,
  format: Format = "jpeg",
  color = { r: 200, g: 100, b: 50 },
): Promise<Buffer> {
  const base = sharp({ create: { width, height, channels: 3, background: color } });
  switch (format) {
    case "png":
      return base.png().toBuffer();
    case "webp":
      return base.webp().toBuffer();
    case "gif":
      return base.gif().toBuffer();
    case "tiff":
      return base.tiff().toBuffer();
    default:
      return base.jpeg().toBuffer();
  }
}

/** A provider whose behaviour the test controls. Records every call. */
export class FakeProvider implements TryOnProvider {
  readonly isMock = false;
  readonly description = "fake";
  calls: TryOnInput[] = [];
  behavior: (input: TryOnInput) => Promise<TryOnOutput>;

  constructor(
    readonly id: string,
    readonly estimatedCostUsd = 0.05,
    readonly supportedCategories: readonly Category[] = CATEGORIES,
    readonly label = `Fake ${id}`,
  ) {
    this.behavior = async () => ({ image: await makeImage(300, 400, "png", { r: 0, g: 200, b: 0 }), costUsd: this.estimatedCostUsd });
  }

  async run(input: TryOnInput): Promise<TryOnOutput> {
    this.calls.push(input);
    return this.behavior(input);
  }
}

type JsonArgs = Parameters<GeminiGateway["generateJson"]>[0];
type ImageArgs = Parameters<GeminiGateway["generateImage"]>[0];

/** Scriptable Gemini fake. By default: recognizes every image as a top, dresses, and gives advice 8/10. */
export class FakeGemini implements GeminiGateway {
  jsonCalls: JsonArgs[] = [];
  imageCalls: ImageArgs[] = [];
  analyze: (args: JsonArgs) => Promise<unknown> = async (args) => ({
    items: (args.images ?? []).map((_img: InputImage, i: number) => ({
      type: i === 0 ? "top" : i === 1 ? "bottom" : i === 2 ? "shoes" : "hat",
      name: `Əşya ${i + 1}`,
      description: `item ${i + 1}`,
      color: "qara",
      isClothing: true,
    })),
  });
  advise: (args: JsonArgs) => Promise<unknown> = async () => ({
    score: 8,
    summary: "Yaxşı kombindir",
    good: ["Rənglər uyğundur"],
    improve: ["Kəmər əlavə edin"],
  });
  dress: (args: ImageArgs) => Promise<Buffer> = async () => makeImage(400, 600, "png", { r: 10, g: 120, b: 200 });

  async generateJson(args: JsonArgs): Promise<unknown> {
    this.jsonCalls.push(args);
    return args.schema && JSON.stringify(args.schema).includes('"score"') ? this.advise(args) : this.analyze(args);
  }

  async generateImage(args: ImageArgs): Promise<Buffer> {
    this.imageCalls.push(args);
    return this.dress(args);
  }
}

export interface TestApp {
  repo: MemoryRepository;
  storage: MemoryStorage;
  registry: ProviderRegistry;
  service: TryOnService;
  outfits: OutfitService;
  gemini: FakeGemini;
  handlers: ReturnType<typeof createHandlers>;
  tasks: Promise<void>[];
  providers: FakeProvider[];
  /** Waits for every background run started so far. */
  flush(): Promise<void>;
}

export function createTestApp(
  options: {
    providers?: FakeProvider[];
    timeoutMs?: number;
    now?: () => number;
    gemini?: FakeGemini | null;
    imageModel?: string;
  } = {},
): TestApp {
  const providers = options.providers ?? [new FakeProvider("a"), new FakeProvider("b", 0.1)];
  const repo = new MemoryRepository();
  const storage = new MemoryStorage();
  const registry = new ProviderRegistry(providers);
  const tasks: Promise<void>[] = [];
  const service = new TryOnService({
    repo,
    storage,
    registry,
    timeoutMs: options.timeoutMs ?? 5000,
    schedule: (task) => {
      tasks.push(task());
    },
    now: options.now,
  });
  const gemini = options.gemini === undefined ? new FakeGemini() : options.gemini;
  const outfits = new OutfitService({
    repo,
    storage,
    gateway: gemini,
    textModel: "test-text",
    imageModel: options.imageModel ?? "gemini-3.1-flash-image",
    timeoutMs: options.timeoutMs ?? 5000,
    schedule: (task) => {
      tasks.push(task());
    },
    now: options.now,
  });
  const handlers = createHandlers({ service, registry, outfits });
  return {
    repo,
    storage,
    registry,
    service,
    outfits,
    gemini: gemini ?? new FakeGemini(),
    handlers,
    tasks,
    providers,
    flush: async () => {
      await Promise.all(tasks);
    },
  };
}

export async function uploadPair(app: TestApp) {
  const person = await app.service.uploadImage(await makeImage(600, 800), "person");
  const garment = await app.service.uploadImage(await makeImage(500, 500, "png"), "garment");
  return { person, garment };
}

// ---------- fake fetch for the fal client ----------

export interface FakeCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

export type Route = (call: FakeCall) => Response | Promise<Response>;

/** fetch replacement: each request is answered by the first matching route. */
export function fakeFetch(routes: Array<[RegExp | string, Route]>) {
  const calls: FakeCall[] = [];
  const fn = async (input: string, init: RequestInit = {}): Promise<Response> => {
    if (init.signal?.aborted) throw init.signal.reason ?? new DOMException("Aborted", "AbortError");
    const headers = Object.fromEntries(new Headers(init.headers as HeadersInit | undefined).entries());
    let body: unknown = init.body ?? null;
    if (typeof body === "string") {
      try {
        body = JSON.parse(body);
      } catch {
        /* keep string */
      }
    }
    const call: FakeCall = { url: input, method: (init.method ?? "GET").toUpperCase(), headers, body };
    calls.push(call);
    for (const [pattern, route] of routes) {
      const matches = typeof pattern === "string" ? input === pattern : pattern.test(input);
      if (matches) return route(call);
    }
    return new Response(JSON.stringify({ detail: `no route for ${input}` }), { status: 404 });
  };
  return { fn, calls };
}

export const jsonResponse = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });

export function multipartRequest(fields: Record<string, string | Blob>, url = "http://localhost/api/images"): Request {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  return new Request(url, { method: "POST", body: form });
}

export function jsonRequest(url: string, body: unknown, method = "POST"): Request {
  return new Request(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

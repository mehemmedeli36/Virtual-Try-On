import { abortableSleep } from "../types";
import type { FetchFn } from "../fal/client";

export class GradioError extends Error {
  constructor(
    message: string,
    public readonly httpStatus: number | null = null,
  ) {
    super(message);
    this.name = "GradioError";
  }
}

/** How Gradio describes a file in inputs and outputs. */
export interface GradioFileData {
  path: string;
  url?: string | null;
  orig_name?: string | null;
  mime_type?: string | null;
  meta: { _type: "gradio.FileData" };
}

export interface GradioClientOptions {
  /** e.g. https://yisol-idm-vton.hf.space */
  baseUrl: string;
  /** "" for Gradio 4, "/gradio_api" for Gradio 5+. */
  apiPrefix: "" | "/gradio_api";
  /** Hugging Face token. Optional, but gives a bigger free GPU quota on ZeroGPU spaces. */
  token?: string | null;
  fetch?: FetchFn;
  /** Retries when the space is waking up (HTTP 503). */
  wakeRetries?: number;
  wakeDelayMs?: number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export interface SseEvent {
  event: string;
  data: string;
}

/** Parses a text/event-stream body into events. Tolerates \r\n and missing trailing newlines. */
export function parseSse(text: string): SseEvent[] {
  const events: SseEvent[] = [];
  let event = "";
  let data: string[] = [];
  const flush = () => {
    if (event || data.length) events.push({ event: event || "message", data: data.join("\n") });
    event = "";
    data = [];
  };
  for (const raw of text.split(/\r?\n/)) {
    if (raw === "") {
      flush();
      continue;
    }
    if (raw.startsWith(":")) continue;
    const idx = raw.indexOf(":");
    const field = idx === -1 ? raw : raw.slice(0, idx);
    const value = idx === -1 ? "" : raw.slice(idx + 1).replace(/^ /, "");
    if (field === "event") {
      // A new event line without a blank line in between still starts a new event.
      if (event || data.length) flush();
      event = value;
    } else if (field === "data") {
      data.push(value);
    }
  }
  flush();
  return events;
}

function errorText(data: string): string {
  if (!data || data === "null") return "";
  try {
    const parsed = JSON.parse(data);
    if (typeof parsed === "string") return parsed;
    if (parsed && typeof parsed === "object") {
      const o = parsed as { message?: unknown; error?: unknown; title?: unknown };
      const msg = o.message ?? o.error ?? o.title;
      if (typeof msg === "string") return msg;
    }
    return JSON.stringify(parsed);
  } catch {
    return data;
  }
}

/**
 * Minimal client for a Gradio app's HTTP API (as used by Hugging Face Spaces):
 *   POST {base}{prefix}/upload               → server file paths
 *   POST {base}{prefix}/call/{api}           → { event_id }
 *   GET  {base}{prefix}/call/{api}/{event_id} → SSE stream ending in `complete` or `error`
 */
export class GradioClient {
  readonly baseUrl: string;
  readonly apiPrefix: "" | "/gradio_api";
  private readonly token: string | null;
  private readonly fetchFn: FetchFn;
  private readonly wakeRetries: number;
  private readonly wakeDelayMs: number;
  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;

  constructor(options: GradioClientOptions) {
    if (!/^https?:\/\//.test(options.baseUrl)) throw new Error(`Invalid Gradio base URL: ${options.baseUrl}`);
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.apiPrefix = options.apiPrefix;
    this.token = options.token ?? null;
    this.fetchFn = options.fetch ?? ((input, init) => fetch(input, init));
    this.wakeRetries = options.wakeRetries ?? 3;
    this.wakeDelayMs = options.wakeDelayMs ?? 10_000;
    this.sleep = options.sleep ?? abortableSleep;
  }

  isOwnUrl(url: string): boolean {
    return url === this.baseUrl || url.startsWith(`${this.baseUrl}/`);
  }

  private url(path: string): string {
    return `${this.baseUrl}${this.apiPrefix}${path}`;
  }

  private authHeaders(): Record<string, string> {
    return this.token ? { Authorization: `Bearer ${this.token}` } : {};
  }

  /** fetch with auth, retrying while a sleeping space wakes up (503). */
  private async send(url: string, init: RequestInit, what: string): Promise<Response> {
    // Only ever send the token to the space itself, never to another host named in a response.
    const auth = this.isOwnUrl(url) ? this.authHeaders() : {};
    for (let attempt = 0; ; attempt++) {
      const res = await this.fetchFn(url, { ...init, headers: { ...auth, ...(init.headers ?? {}) } });
      if (res.status === 503 && attempt < this.wakeRetries) {
        await res.text().catch(() => "");
        await this.sleep(this.wakeDelayMs, init.signal ?? undefined);
        continue;
      }
      if (!res.ok) {
        const body = (await res.text().catch(() => "")).slice(0, 300);
        const hint = res.status === 503 ? " (Space yatır və ya oyanır, bir az sonra yenidən cəhd edin)" : "";
        throw new GradioError(`Gradio ${what} failed (HTTP ${res.status})${hint}${body ? `: ${body}` : ""}`, res.status);
      }
      return res;
    }
  }

  async upload(buffer: Buffer, fileName: string, mimeType: string, signal?: AbortSignal): Promise<GradioFileData> {
    const form = new FormData();
    form.append("files", new Blob([new Uint8Array(buffer)], { type: mimeType }), fileName);
    const res = await this.send(this.url("/upload"), { method: "POST", body: form, signal }, "upload");
    const paths = (await res.json().catch(() => null)) as unknown;
    if (!Array.isArray(paths) || typeof paths[0] !== "string") {
      throw new GradioError("Gradio upload returned an unexpected response");
    }
    return { path: paths[0], orig_name: fileName, mime_type: mimeType, meta: { _type: "gradio.FileData" } };
  }

  /** Calls a named endpoint and returns its output list. */
  async call(apiName: string, data: unknown[], signal?: AbortSignal): Promise<unknown[]> {
    const name = apiName.replace(/^\/+/, "");
    const start = await this.send(
      this.url(`/call/${name}`),
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ data }), signal },
      "call",
    );
    const started = (await start.json().catch(() => null)) as { event_id?: unknown } | null;
    if (!started || typeof started.event_id !== "string") {
      throw new GradioError("Gradio call returned no event_id");
    }

    const stream = await this.send(this.url(`/call/${name}/${started.event_id}`), { method: "GET", signal }, "result");
    const events = parseSse(await stream.text());

    const final = [...events].reverse().find((e) => e.event === "complete" || e.event === "error");
    if (!final) throw new GradioError("Gradio stream ended without a result");
    if (final.event === "error") {
      const msg = errorText(final.data);
      throw new GradioError(`Space xəta qaytardı${msg ? `: ${msg}` : " (çox güman ki, pulsuz GPU limiti bitib və ya növbə doludur)"}`);
    }
    let output: unknown;
    try {
      output = JSON.parse(final.data);
    } catch {
      throw new GradioError("Gradio returned invalid JSON in the result");
    }
    if (!Array.isArray(output)) throw new GradioError("Gradio result is not a list");
    return output;
  }

  /** URL of an output file: its own `url`, or one built from its server path. */
  fileUrl(file: unknown): string {
    const f = (file ?? {}) as { url?: unknown; path?: unknown };
    if (typeof f.url === "string" && /^https?:\/\//.test(f.url)) return f.url;
    if (typeof f.path === "string" && f.path.length > 0) return `${this.baseUrl}${this.apiPrefix}/file=${f.path}`;
    if (typeof file === "string" && /^https?:\/\//.test(file)) return file;
    throw new GradioError("Result has no image file");
  }

  async download(file: unknown, signal?: AbortSignal): Promise<Buffer> {
    const url = this.fileUrl(file);
    const res = await this.send(url, { method: "GET", signal }, "download");
    return Buffer.from(await res.arrayBuffer());
  }
}

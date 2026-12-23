import { abortableSleep } from "../types";
import { fromDataUri } from "../../images/process";

export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

export class FalError extends Error {
  constructor(
    message: string,
    public readonly httpStatus: number | null = null,
    public readonly detail: unknown = null,
  ) {
    super(message);
    this.name = "FalError";
  }
}

export interface FalClientOptions {
  apiKey: string;
  fetch?: FetchFn;
  baseUrl?: string;
  pollIntervalMs?: number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export interface FalSubmission {
  requestId: string;
  statusUrl: string;
  responseUrl: string;
}

export type FalQueueStatus = "IN_QUEUE" | "IN_PROGRESS" | "COMPLETED";

/** Max characters of an error body kept in messages, so huge HTML pages do not end up in the DB. */
const MAX_DETAIL_CHARS = 500;

function describeDetail(body: unknown): string {
  if (body == null) return "";
  if (typeof body === "string") return body.slice(0, MAX_DETAIL_CHARS);
  const detail = (body as { detail?: unknown }).detail ?? body;
  if (Array.isArray(detail)) {
    // FastAPI-style validation errors: [{ loc: [...], msg: "..." }]
    return detail
      .map((d) => {
        const item = d as { loc?: unknown[]; msg?: string };
        const loc = Array.isArray(item.loc) ? item.loc.join(".") : "";
        return loc ? `${loc}: ${item.msg ?? ""}` : (item.msg ?? JSON.stringify(d));
      })
      .join("; ")
      .slice(0, MAX_DETAIL_CHARS);
  }
  if (typeof detail === "string") return detail.slice(0, MAX_DETAIL_CHARS);
  return JSON.stringify(detail).slice(0, MAX_DETAIL_CHARS);
}

async function readBody(res: Response): Promise<unknown> {
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/**
 * Minimal client for the fal.ai queue REST API:
 * POST https://queue.fal.run/<endpoint> → poll status_url → GET response_url.
 */
export class FalQueueClient {
  private readonly apiKey: string;
  private readonly fetchFn: FetchFn;
  private readonly baseUrl: string;
  private readonly pollIntervalMs: number;
  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;

  constructor(options: FalClientOptions) {
    if (!options.apiKey) throw new Error("FAL_KEY is required for fal providers");
    this.apiKey = options.apiKey;
    this.fetchFn = options.fetch ?? ((input, init) => fetch(input, init));
    this.baseUrl = (options.baseUrl ?? "https://queue.fal.run").replace(/\/+$/, "");
    this.pollIntervalMs = options.pollIntervalMs ?? 1500;
    this.sleep = options.sleep ?? abortableSleep;
  }

  private headers(): Record<string, string> {
    return { Authorization: `Key ${this.apiKey}`, "Content-Type": "application/json" };
  }

  private async request(url: string, init: RequestInit, what: string): Promise<unknown> {
    const res = await this.fetchFn(url, { ...init, headers: { ...this.headers(), ...(init.headers ?? {}) } });
    const body = await readBody(res);
    if (!res.ok) {
      const detail = describeDetail(body);
      throw new FalError(`fal ${what} failed (HTTP ${res.status})${detail ? `: ${detail}` : ""}`, res.status, body);
    }
    return body;
  }

  async submit(endpoint: string, input: unknown, signal?: AbortSignal): Promise<FalSubmission> {
    const cleanEndpoint = endpoint.replace(/^\/+|\/+$/g, "");
    const body = (await this.request(
      `${this.baseUrl}/${cleanEndpoint}`,
      { method: "POST", body: JSON.stringify(input), signal },
      "submit",
    )) as Partial<{ request_id: string; status_url: string; response_url: string }> | null;

    if (!body?.request_id || !body.status_url || !body.response_url) {
      throw new FalError("fal submit returned an unexpected response", null, body);
    }
    return { requestId: body.request_id, statusUrl: body.status_url, responseUrl: body.response_url };
  }

  async status(submission: FalSubmission, signal?: AbortSignal): Promise<{ status: FalQueueStatus; error?: string }> {
    const body = (await this.request(submission.statusUrl, { method: "GET", signal }, "status")) as {
      status?: string;
      error?: unknown;
      error_type?: string;
    } | null;
    const status = body?.status;
    if (status !== "IN_QUEUE" && status !== "IN_PROGRESS" && status !== "COMPLETED") {
      throw new FalError(`fal status returned unknown status: ${String(status)}`, null, body);
    }
    const error = body?.error
      ? `${body.error_type ? `${body.error_type}: ` : ""}${describeDetail(body.error)}`
      : undefined;
    return { status, error };
  }

  async waitForCompletion(submission: FalSubmission, signal?: AbortSignal): Promise<void> {
    for (;;) {
      const { status, error } = await this.status(submission, signal);
      if (status === "COMPLETED") {
        if (error) throw new FalError(`fal request failed: ${error}`);
        return;
      }
      await this.sleep(this.pollIntervalMs, signal);
    }
  }

  async result(submission: FalSubmission, signal?: AbortSignal): Promise<unknown> {
    return this.request(submission.responseUrl, { method: "GET", signal }, "result");
  }

  /** Submit, wait, and return the model output. */
  async run(endpoint: string, input: unknown, signal?: AbortSignal): Promise<unknown> {
    const submission = await this.submit(endpoint, input, signal);
    await this.waitForCompletion(submission, signal);
    return this.result(submission, signal);
  }

  /** Downloads an output file (https URL or data URI). No auth header: output URLs are public CDN links. */
  async download(url: string, signal?: AbortSignal): Promise<Buffer> {
    const dataUri = fromDataUri(url);
    if (dataUri) return dataUri.buffer;
    if (!/^https?:\/\//.test(url)) throw new FalError(`Unsupported output URL: ${url.slice(0, 80)}`);
    const res = await this.fetchFn(url, { method: "GET", signal });
    if (!res.ok) throw new FalError(`Downloading result failed (HTTP ${res.status})`, res.status);
    return Buffer.from(await res.arrayBuffer());
  }
}

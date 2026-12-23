import { errorMessage } from "../errors";
import { abortableSleep, type InputImage } from "../providers/types";

/** The two things the outfit pipeline needs from Gemini. Tests use a fake implementation. */
export interface GeminiGateway {
  generateJson(args: {
    model: string;
    instructions: string;
    text?: string;
    images?: InputImage[];
    schema: unknown;
    signal?: AbortSignal;
  }): Promise<unknown>;
  generateImage(args: { model: string; prompt: string; images: InputImage[]; signal?: AbortSignal }): Promise<Buffer>;
}

/** Minimal shape of `GoogleGenAI.models` that we use, so the SDK can be replaced in tests. */
export interface GenerateContentClient {
  generateContent(params: {
    model: string;
    contents: Array<{ role: string; parts: Array<Record<string, unknown>> }>;
    config?: Record<string, unknown>;
  }): Promise<GenerateContentResult>;
}

export interface GenerateContentResult {
  text?: string;
  candidates?: Array<{
    finishReason?: string;
    finishMessage?: string;
    content?: { parts?: Array<{ text?: string; inlineData?: { mimeType?: string; data?: string } }> };
  }>;
  promptFeedback?: { blockReason?: string; blockReasonMessage?: string };
}

export class GeminiError extends Error {
  constructor(
    message: string,
    public readonly kind: "quota" | "auth" | "safety" | "empty" | "format" | "region" | "busy" | "other",
  ) {
    super(message);
    this.name = "GeminiError";
  }
}

const SAFETY_REASONS = new Set(["SAFETY", "IMAGE_SAFETY", "PROHIBITED_CONTENT", "IMAGE_PROHIBITED_CONTENT", "BLOCKLIST", "SPII", "RECITATION", "OTHER"]);

/** Turns SDK/HTTP errors into short Azerbaijani messages with the likely fix. */
export function explainGeminiError(err: unknown, what: "text" | "image"): GeminiError {
  if (err instanceof GeminiError) return err;
  const status = (err as { status?: unknown })?.status;
  const msg = errorMessage(err);
  const lower = msg.toLowerCase();
  if (status === 429 || lower.includes("resource_exhausted") || lower.includes("quota")) {
    return new GeminiError(
      what === "image"
        ? "Şəkil modeli üçün pulsuz limit yoxdur və ya bitib. Google AI Studio-da layihəyə ödəniş (billing) qoşulmalıdır."
        : "Gemini pulsuz limiti bitib (dəqiqəlik və ya gündəlik). Bir az sonra yenidən cəhd edin.",
      "quota",
    );
  }
  if (status === 503 || status === 500 || lower.includes("unavailable") || lower.includes("high demand") || lower.includes("overloaded")) {
    return new GeminiError("Gemini hazırda çox yüklənib (Google tərəfində müvəqqəti problem). Bir neçə dəqiqə sonra yenidən cəhd edin.", "busy");
  }
  if (lower.includes("api key not valid") || lower.includes("api_key_invalid") || status === 401) {
    return new GeminiError("GEMINI_API_KEY yanlışdır. Açarı Google AI Studio-dan yenidən kopyalayın.", "auth");
  }
  if (lower.includes("fetch failed") || lower.includes("enotfound") || lower.includes("econnrefused") || lower.includes("etimedout")) {
    return new GeminiError("Google serverinə qoşulmaq alınmadı. İnternet bağlantısını (və ya VPN/proxy-ni) yoxlayın.", "other");
  }
  if (lower.includes("location is not supported") || lower.includes("user location")) {
    return new GeminiError("Gemini API bu regionda dəstəklənmir.", "region");
  }
  if (status === 403 || lower.includes("permission")) {
    return new GeminiError(`Gemini icazə vermədi (403): ${msg.slice(0, 200)}`, "auth");
  }
  if (status === 404 || lower.includes("not found")) {
    return new GeminiError(`Model tapılmadı: ${msg.slice(0, 200)}. .env-də model adını yoxlayın.`, "other");
  }
  return new GeminiError(`Gemini xətası: ${msg.slice(0, 300)}`, "other");
}

function imagePart(img: InputImage) {
  return { inlineData: { mimeType: img.mimeType, data: img.buffer.toString("base64") } };
}

function checkBlocked(res: GenerateContentResult): void {
  const block = res.promptFeedback?.blockReason;
  if (block) {
    throw new GeminiError(`Sorğu təhlükəsizlik filtrinə düşdü (${block}). Başqa şəkillə cəhd edin.`, "safety");
  }
  const reason = res.candidates?.[0]?.finishReason;
  if (reason && SAFETY_REASONS.has(reason)) {
    throw new GeminiError(`Nəticə təhlükəsizlik filtrinə düşdü (${reason}). Başqa şəkillə cəhd edin.`, "safety");
  }
}

function responseText(res: GenerateContentResult): string {
  if (typeof res.text === "string" && res.text.length > 0) return res.text;
  const parts = res.candidates?.[0]?.content?.parts ?? [];
  return parts.map((p) => p.text ?? "").join("");
}

/** Parses JSON, tolerating a ```json fence around it. */
export function parseJsonText(text: string): unknown {
  const trimmed = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try {
    return JSON.parse(trimmed);
  } catch {
    throw new GeminiError("AI cavabı düzgün JSON deyil.", "format");
  }
}

/** True for temporary server-side errors that are worth retrying (503 overloaded, 500 internal). */
export function isRetryable(err: unknown): boolean {
  const status = (err as { status?: unknown })?.status;
  if (status === 503 || status === 500) return true;
  const lower = errorMessage(err).toLowerCase();
  return lower.includes('"code":503') || lower.includes("unavailable") || lower.includes("high demand") || lower.includes("overloaded");
}

export interface RetryOptions {
  /** Delays before each retry; the number of entries is the number of retries. */
  delaysMs?: number[];
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

/** Gemini through the official @google/genai SDK (models.generateContent). */
export class SdkGeminiGateway implements GeminiGateway {
  private readonly delaysMs: number[];
  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;

  constructor(
    private readonly client: GenerateContentClient,
    retry: RetryOptions = {},
  ) {
    this.delaysMs = retry.delaysMs ?? [2000, 5000, 10000];
    this.sleep = retry.sleep ?? abortableSleep;
  }

  /** Calls generateContent, retrying temporary 500/503 errors with growing pauses. */
  private async call(params: Parameters<GenerateContentClient["generateContent"]>[0], signal?: AbortSignal) {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.client.generateContent(params);
      } catch (err) {
        if (signal?.aborted || attempt >= this.delaysMs.length || !isRetryable(err)) throw err;
        await this.sleep(this.delaysMs[attempt], signal);
      }
    }
  }

  async generateJson(args: Parameters<GeminiGateway["generateJson"]>[0]): Promise<unknown> {
    let res: GenerateContentResult;
    try {
      res = await this.call({
        model: args.model,
        contents: [
          {
            role: "user",
            parts: [...(args.images ?? []).map(imagePart), ...(args.text ? [{ text: args.text }] : [])],
          },
        ],
        config: {
          systemInstruction: args.instructions,
          responseMimeType: "application/json",
          responseJsonSchema: args.schema,
          temperature: 0.2,
          abortSignal: args.signal,
        },
      }, args.signal);
    } catch (err) {
      if (args.signal?.aborted) throw err;
      throw explainGeminiError(err, "text");
    }
    checkBlocked(res);
    const text = responseText(res);
    if (!text) throw new GeminiError("AI boş cavab qaytardı.", "empty");
    return parseJsonText(text);
  }

  async generateImage(args: Parameters<GeminiGateway["generateImage"]>[0]): Promise<Buffer> {
    let res: GenerateContentResult;
    try {
      res = await this.call(
        {
          model: args.model,
          contents: [{ role: "user", parts: [...args.images.map(imagePart), { text: args.prompt }] }],
          config: { responseModalities: ["IMAGE"], abortSignal: args.signal },
        },
        args.signal,
      );
    } catch (err) {
      if (args.signal?.aborted) throw err;
      throw explainGeminiError(err, "image");
    }
    checkBlocked(res);
    const parts = res.candidates?.[0]?.content?.parts ?? [];
    const image = parts.find((p) => p.inlineData?.data && (p.inlineData.mimeType ?? "image/").startsWith("image/"));
    if (!image?.inlineData?.data) {
      const said = parts.map((p) => p.text ?? "").join(" ").trim();
      throw new GeminiError(`Model şəkil qaytarmadı${said ? `: ${said.slice(0, 200)}` : "."}`, "empty");
    }
    return Buffer.from(image.inlineData.data, "base64");
  }
}

/** Builds the real gateway lazily so the SDK is only loaded when a key is configured. */
export async function createSdkGateway(apiKey: string): Promise<SdkGeminiGateway> {
  const { GoogleGenAI } = await import("@google/genai");
  const ai = new GoogleGenAI({ apiKey });
  return new SdkGeminiGateway(ai.models as unknown as GenerateContentClient);
}

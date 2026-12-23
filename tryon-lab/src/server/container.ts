import path from "node:path";
import { loadConfig } from "@/lib/config";
import { createRegistry } from "@/lib/providers/registry";
import { MemoryRepository } from "@/lib/repo/memory";
import { MongoRepository } from "@/lib/repo/mongo";
import type { Repository } from "@/lib/repo/types";
import { TryOnService } from "@/lib/services/tryon-service";
import { LocalStorage } from "@/lib/storage/storage";
import { buildDressers, GeminiDresser, QwenFastHfDresser } from "@/lib/outfit/dressers";
import { createSdkGateway } from "@/lib/outfit/gemini";
import { OutfitService } from "@/lib/outfit/outfit-service";
import { createHandlers, type Handlers } from "./handlers";

/**
 * Builds the app once per server process. Kept on globalThis so `next dev`
 * hot reloads do not open a new MongoDB connection on every change.
 */
const g = globalThis as unknown as { __tryonLab?: Promise<Handlers> };

async function build(): Promise<Handlers> {
  const config = loadConfig();
  let repo: Repository;
  if (config.mongodbUri) {
    repo = await MongoRepository.connect(config.mongodbUri);
  } else {
    console.warn("[tryon-lab] MONGODB_URI is empty: data is kept in memory and lost on restart.");
    repo = new MemoryRepository();
  }
  if (!config.falKey) {
    console.warn("[tryon-lab] FAL_KEY is empty: paid fal.ai models are off.");
  }
  if (config.enableHf && !config.hfToken) {
    console.warn("[tryon-lab] HF_TOKEN is empty: free Hugging Face spaces run with the small anonymous GPU quota.");
  }

  const registry = createRegistry({
    falKey: config.falKey,
    hfToken: config.hfToken,
    enableHf: config.enableHf,
    mockDelayMs: config.mockDelayMs,
  });
  const storage = new LocalStorage(path.resolve(/*turbopackIgnore: true*/ process.cwd(), config.uploadDir));
  const service = new TryOnService({ repo, storage, registry, timeoutMs: config.tryonTimeoutMs });

  const stale = await service.failStaleRuns();
  if (stale > 0) console.warn(`[tryon-lab] marked ${stale} unfinished run(s) as failed.`);

  if (!config.geminiApiKey) {
    console.warn("[tryon-lab] GEMINI_API_KEY is empty: outfit mode (/outfit) is off.");
  }
  const gateway = config.geminiApiKey ? await createSdkGateway(config.geminiApiKey) : null;
  const outfits = new OutfitService({
    repo,
    storage,
    gateway,
    textModel: config.geminiTextModel,
    imageModel: config.geminiImageModel,
    dressers: buildDressers(
      config.outfitDresser,
      gateway ? new GeminiDresser(gateway, config.geminiImageModel) : null,
      new QwenFastHfDresser({ token: config.hfToken }),
    ),
    timeoutMs: config.tryonTimeoutMs,
  });
  const staleOutfits = await outfits.failStaleRuns();
  if (staleOutfits > 0) console.warn(`[tryon-lab] marked ${staleOutfits} unfinished outfit(s) as failed.`);

  return createHandlers({ service, registry, outfits });
}

export function getHandlers(): Promise<Handlers> {
  if (!g.__tryonLab) {
    g.__tryonLab = build().catch((err) => {
      g.__tryonLab = undefined; // allow a retry on the next request
      throw err;
    });
  }
  return g.__tryonLab;
}

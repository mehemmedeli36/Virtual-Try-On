# CLAUDE.md

Try-On Lab: a test bench for virtual try-on AI models. The user uploads a person photo and a garment photo, runs several models side by side, and rates the results. The goal is to measure how well each AI works, not to ship a consumer product (no auth, no users).

The owner writes in Azerbaijani. Reply in Azerbaijani; keep code, identifiers and commit messages in English. UI text is Azerbaijani.

## Commands

- `npm run dev`: dev server on :3000
- `npm test`: all tests (vitest). Must pass before any change is done.
- `npm run typecheck`: `tsc --noEmit`
- `npm run build`: production build
- `TEST_MONGODB_URI=mongodb://localhost:27017 npm test`: also runs the Mongo repository contract tests

## Architecture

- Next.js 16 App Router, TypeScript strict, MongoDB via Mongoose, sharp for images, zod for validation.
- `src/app/api/**/route.ts` files are thin: they call `withHandlers` → `src/server/handlers.ts`.
- Handlers depend on `TryOnService` (`src/lib/services/tryon-service.ts`), which holds the business logic.
- Dependencies are built once in `src/server/container.ts` (cached on `globalThis` for hot reload).
- `Repository` interface (`src/lib/repo/types.ts`) has `MongoRepository` and `MemoryRepository`. Without `MONGODB_URI` the memory one is used.
- `TryOnProvider` interface (`src/lib/providers/types.ts`). Three sources, in this order:
  - `MockProvider`: always available, free, fake.
  - Free Hugging Face Spaces (`src/lib/providers/hf/`): `GradioClient` talks to the Gradio HTTP API (upload → call → SSE stream → download). Space definitions in `hf/spaces.ts`. On by default (`ENABLE_HF_SPACES`), `HF_TOKEN` optional (raises the ZeroGPU quota). The token is only sent to the space's own host.
  - Paid fal.ai models (`src/lib/providers/fal/models.ts`), only when `FAL_KEY` is set. Not pre-selected in the UI.
- Outfit mode (`/outfit`, `src/lib/outfit/`): person + up to 8 item photos. `OutfitService.run` = analyze items (Gemini text model, JSON schema) → in parallel: dress and advise. Dressing goes through `Dresser`s (`outfit/dressers.ts`) tried in order until one works: `GeminiDresser` (paid) and `QwenHfDresser` (free Qwen-Image-Edit-2509 HF space, Gradio `/infer`); order from `OUTFIT_DRESSER`. Items are sent as separate images when they fit the model's reference limit, otherwise as one collage. Dress/advice failures are stored in `dressError`/`adviceError` and do not fail the outfit; only analysis failure does. Gemini is behind the `GeminiGateway` interface (`outfit/gemini.ts`, real one uses `@google/genai`); tests use `FakeGemini` from `tests/helpers.ts`. Off when `GEMINI_API_KEY` is empty.
- Try-ons run in the background after `POST /api/tryons` returns 202; the UI polls `GET /api/tryons?ids=...`.
- Status flow: pending → processing → completed | failed. Claiming uses a conditional update (`expectedStatus`), so a run never executes twice.

## Rules

- Never call real paid APIs from tests (fal, Hugging Face, Gemini). Use `fakeFetch` / `FakeProvider` from `tests/helpers.ts`.
- Use the mock provider during development; real fal.ai calls cost money.
- Never commit `.env` or put `FAL_KEY` in code.
- Every new feature or bug fix gets tests, as many as reasonable (the owner wants extensive tests). Shared `Repository` behaviour goes in `tests/repo-contract.ts` so both implementations are checked.
- Adding a fal model = one entry in `FAL_MODELS` + tests in `tests/unit/fal-models.test.ts`. Check field names on the model's fal.ai API page first.
- Adding a HF space = one entry in `HF_SPACES` + tests in `tests/unit/hf-providers.test.ts`. Check the parameter order at `https://<space>.hf.space/gradio_api/info` (Gradio 5) or `/info` (Gradio 4) first.
- User-facing error messages are Azerbaijani and go through `AppError` (`src/lib/errors.ts`).

import { AppError } from "@/lib/errors";
import { errorResponse, type Handlers } from "./handlers";
import { getHandlers } from "./container";

/** Runs a route with the app's handlers; a startup failure (e.g. MongoDB down) becomes a clear 503. */
export async function withHandlers(fn: (h: Handlers) => Promise<Response>): Promise<Response> {
  let handlers: Handlers;
  try {
    handlers = await getHandlers();
  } catch (err) {
    console.error("[tryon-lab] startup failed:", err);
    return errorResponse(
      new AppError(503, "Server başlaya bilmədi. MongoDB işləyirmi? MONGODB_URI-ni yoxlayın.", "startup_failed"),
    );
  }
  return fn(handlers);
}

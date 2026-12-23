/** Error with an HTTP status and a message safe to show to the user. */
export class AppError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly code: string = "error",
  ) {
    super(message);
    this.name = "AppError";
  }
}

export const badRequest = (message: string, code = "bad_request") => new AppError(400, message, code);
export const notFound = (message: string) => new AppError(404, message, "not_found");
export const conflict = (message: string) => new AppError(409, message, "conflict");
export const payloadTooLarge = (message: string) => new AppError(413, message, "payload_too_large");
export const unsupportedMedia = (message: string) => new AppError(415, message, "unsupported_media");

export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === "string") return err;
  try {
    return JSON.stringify(err) ?? String(err);
  } catch {
    return String(err);
  }
}

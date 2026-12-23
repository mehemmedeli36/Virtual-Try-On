import { describe, expect, it } from "vitest";
import { AppError, badRequest, conflict, errorMessage, notFound, payloadTooLarge, unsupportedMedia } from "@/lib/errors";

describe("AppError factories", () => {
  it.each([
    [badRequest("x"), 400, "bad_request"],
    [badRequest("x", "custom"), 400, "custom"],
    [notFound("x"), 404, "not_found"],
    [conflict("x"), 409, "conflict"],
    [payloadTooLarge("x"), 413, "payload_too_large"],
    [unsupportedMedia("x"), 415, "unsupported_media"],
  ])("builds status and code (%#)", (err, status, code) => {
    expect(err).toBeInstanceOf(AppError);
    expect(err).toBeInstanceOf(Error);
    expect(err.status).toBe(status);
    expect(err.code).toBe(code);
    expect(err.message).toBe("x");
    expect(err.name).toBe("AppError");
  });

  it("defaults code to 'error'", () => {
    expect(new AppError(500, "boom").code).toBe("error");
  });
});

describe("errorMessage", () => {
  it("reads Error.message", () => expect(errorMessage(new Error("hi"))).toBe("hi"));
  it("passes strings through", () => expect(errorMessage("plain")).toBe("plain"));
  it("stringifies objects", () => expect(errorMessage({ a: 1 })).toBe('{"a":1}'));
  it("handles numbers", () => expect(errorMessage(42)).toBe("42"));
  it("handles circular objects", () => {
    const o: Record<string, unknown> = {};
    o.self = o;
    expect(errorMessage(o)).toBe("[object Object]");
  });
  it("handles undefined", () => expect(errorMessage(undefined)).toBe("undefined"));
});

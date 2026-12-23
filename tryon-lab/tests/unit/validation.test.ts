import { describe, expect, it } from "vitest";
import {
  MAX_PROVIDERS_PER_RUN,
  createTryOnSchema,
  formatZodError,
  idSchema,
  listQuerySchema,
  ratingSchema,
  uploadKindSchema,
} from "@/lib/validation";

const ID_A = "aaaaaaaaaaaaaaaaaaaaaaaa";
const ID_B = "bbbbbbbbbbbbbbbbbbbbbbbb";

const validCreate = { personImageId: ID_A, garmentImageId: ID_B, category: "top", providerIds: ["mock"] };

describe("idSchema", () => {
  it.each([ID_A, "0123456789abcdef01234567"])("accepts %s", (id) => {
    expect(idSchema.safeParse(id).success).toBe(true);
  });
  it.each(["", "abc", ID_A.toUpperCase(), `${ID_A}0`, "zzzzzzzzzzzzzzzzzzzzzzzz", 123, null])("rejects %j", (id) => {
    expect(idSchema.safeParse(id).success).toBe(false);
  });
});

describe("uploadKindSchema", () => {
  it.each(["person", "garment"])("accepts %s", (k) => expect(uploadKindSchema.safeParse(k).success).toBe(true));
  it.each(["result", "", null, "PERSON"])("rejects %j", (k) => expect(uploadKindSchema.safeParse(k).success).toBe(false));
});

describe("createTryOnSchema", () => {
  it("accepts a valid body", () => {
    expect(createTryOnSchema.parse(validCreate)).toEqual(validCreate);
  });

  it.each(["top", "bottom", "full"])("accepts category %s", (category) => {
    expect(createTryOnSchema.safeParse({ ...validCreate, category }).success).toBe(true);
  });

  it.each(["shoes", "", "TOP", null])("rejects category %j", (category) => {
    expect(createTryOnSchema.safeParse({ ...validCreate, category }).success).toBe(false);
  });

  it("rejects an empty provider list", () => {
    const r = createTryOnSchema.safeParse({ ...validCreate, providerIds: [] });
    expect(r.success).toBe(false);
    if (!r.success) expect(formatZodError(r.error)).toMatch(/Ən azı bir AI/);
  });

  it("rejects duplicate providers", () => {
    const r = createTryOnSchema.safeParse({ ...validCreate, providerIds: ["a", "a"] });
    expect(r.success).toBe(false);
    if (!r.success) expect(formatZodError(r.error)).toMatch(/iki dəfə/);
  });

  it("rejects too many providers", () => {
    const ids = Array.from({ length: MAX_PROVIDERS_PER_RUN + 1 }, (_, i) => `p${i}`);
    expect(createTryOnSchema.safeParse({ ...validCreate, providerIds: ids }).success).toBe(false);
  });

  it("accepts exactly the max providers", () => {
    const ids = Array.from({ length: MAX_PROVIDERS_PER_RUN }, (_, i) => `p${i}`);
    expect(createTryOnSchema.safeParse({ ...validCreate, providerIds: ids }).success).toBe(true);
  });

  it.each(["personImageId", "garmentImageId", "category", "providerIds"])("requires %s", (field) => {
    const body: Record<string, unknown> = { ...validCreate };
    delete body[field];
    expect(createTryOnSchema.safeParse(body).success).toBe(false);
  });

  it("rejects bad ids", () => {
    expect(createTryOnSchema.safeParse({ ...validCreate, personImageId: "x" }).success).toBe(false);
  });

  it("rejects an empty provider id string", () => {
    expect(createTryOnSchema.safeParse({ ...validCreate, providerIds: [""] }).success).toBe(false);
  });

  it("rejects non-object input", () => {
    expect(createTryOnSchema.safeParse("hello").success).toBe(false);
    expect(createTryOnSchema.safeParse(null).success).toBe(false);
  });
});

describe("ratingSchema", () => {
  it("fills defaults", () => {
    expect(ratingSchema.parse({ overall: 4 })).toEqual({ overall: 4, criteria: {}, note: "" });
  });

  it.each([1, 2, 3, 4, 5])("accepts overall %i", (overall) => {
    expect(ratingSchema.safeParse({ overall }).success).toBe(true);
  });

  it.each([0, 6, -1, 3.5, "4", null])("rejects overall %j", (overall) => {
    expect(ratingSchema.safeParse({ overall }).success).toBe(false);
  });

  it("accepts partial criteria", () => {
    const r = ratingSchema.parse({ overall: 3, criteria: { garment: 5, fit: 2 } });
    expect(r.criteria).toEqual({ garment: 5, fit: 2 });
  });

  it("accepts all criteria", () => {
    const criteria = { garment: 1, identity: 2, fit: 3, artifacts: 4, background: 5 };
    expect(ratingSchema.parse({ overall: 3, criteria }).criteria).toEqual(criteria);
  });

  it("rejects unknown criteria", () => {
    expect(ratingSchema.safeParse({ overall: 3, criteria: { color: 4 } }).success).toBe(false);
  });

  it("rejects out of range criteria", () => {
    expect(ratingSchema.safeParse({ overall: 3, criteria: { fit: 9 } }).success).toBe(false);
  });

  it("trims the note", () => {
    expect(ratingSchema.parse({ overall: 3, note: "  loqo itib  " }).note).toBe("loqo itib");
  });

  it("rejects a note over 2000 characters", () => {
    expect(ratingSchema.safeParse({ overall: 3, note: "x".repeat(2001) }).success).toBe(false);
  });

  it("accepts Azerbaijani characters in the note", () => {
    expect(ratingSchema.parse({ overall: 3, note: "Əla, şəkil çox gözəldir — ğüöıç" }).note).toContain("ğüöıç");
  });
});

describe("listQuerySchema", () => {
  it("defaults the limit to 200", () => {
    expect(listQuerySchema.parse({}).limit).toBe(200);
  });

  it("coerces limit from string", () => {
    expect(listQuerySchema.parse({ limit: "15" }).limit).toBe(15);
  });

  it.each(["0", "1001", "-3", "abc", "2.5"])("rejects limit %j", (limit) => {
    expect(listQuerySchema.safeParse({ limit }).success).toBe(false);
  });

  it("splits ids", () => {
    expect(listQuerySchema.parse({ ids: `${ID_A}, ${ID_B}` }).ids).toEqual([ID_A, ID_B]);
  });

  it("ignores empty segments in ids", () => {
    expect(listQuerySchema.parse({ ids: `${ID_A},,` }).ids).toEqual([ID_A]);
  });

  it("rejects malformed ids", () => {
    expect(listQuerySchema.safeParse({ ids: "nope" }).success).toBe(false);
  });

  it("rejects more than 100 ids", () => {
    const ids = Array.from({ length: 101 }, () => ID_A).join(",");
    expect(listQuerySchema.safeParse({ ids }).success).toBe(false);
  });

  it.each([
    ["true", true],
    ["false", false],
  ])("parses rated=%s", (raw, expected) => {
    expect(listQuerySchema.parse({ rated: raw }).rated).toBe(expected);
  });

  it("rejects rated=yes", () => {
    expect(listQuerySchema.safeParse({ rated: "yes" }).success).toBe(false);
  });

  it.each(["pending", "processing", "completed", "failed"])("accepts status %s", (status) => {
    expect(listQuerySchema.parse({ status }).status).toBe(status);
  });

  it("rejects an unknown status", () => {
    expect(listQuerySchema.safeParse({ status: "done" }).success).toBe(false);
  });
});

describe("formatZodError", () => {
  it("includes the path", () => {
    const r = createTryOnSchema.safeParse({ ...validCreate, personImageId: "x" });
    expect(r.success).toBe(false);
    if (!r.success) expect(formatZodError(r.error)).toMatch(/^personImageId: /);
  });

  it("joins several issues", () => {
    const r = createTryOnSchema.safeParse({});
    expect(r.success).toBe(false);
    if (!r.success) expect(formatZodError(r.error).split("; ").length).toBeGreaterThanOrEqual(4);
  });
});

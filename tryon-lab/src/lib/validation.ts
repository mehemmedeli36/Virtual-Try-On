import { z } from "zod";
import { CATEGORIES, CRITERIA, TRYON_STATUSES } from "./domain";
import { ID_PATTERN } from "./repo/types";

export const idSchema = z.string().regex(ID_PATTERN, "Yanlış ID formatı");

export const uploadKindSchema = z.enum(["person", "garment"]);

export const MAX_PROVIDERS_PER_RUN = 10;

export const createTryOnSchema = z.object({
  personImageId: idSchema,
  garmentImageId: idSchema,
  category: z.enum(CATEGORIES),
  providerIds: z
    .array(z.string().min(1).max(100))
    .min(1, "Ən azı bir AI seçin")
    .max(MAX_PROVIDERS_PER_RUN, `Ən çox ${MAX_PROVIDERS_PER_RUN} AI seçmək olar`)
    .refine((ids) => new Set(ids).size === ids.length, "Eyni AI iki dəfə seçilib"),
});
export type CreateTryOnBody = z.infer<typeof createTryOnSchema>;

const scoreSchema = z.number().int("Qiymət tam ədəd olmalıdır").min(1).max(5);

export const ratingSchema = z.object({
  overall: scoreSchema,
  criteria: z.partialRecord(z.enum(CRITERIA), scoreSchema).default({}),
  note: z.string().trim().max(2000).default(""),
});
export type RatingBody = z.infer<typeof ratingSchema>;

export const listQuerySchema = z.object({
  providerId: z.string().min(1).max(100).optional(),
  batchId: z.string().min(1).max(100).optional(),
  status: z.enum(TRYON_STATUSES).optional(),
  rated: z
    .enum(["true", "false"])
    .transform((v) => v === "true")
    .optional(),
  ids: z
    .string()
    .transform((v) => v.split(",").map((s) => s.trim()).filter(Boolean))
    .pipe(z.array(idSchema).max(100))
    .optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(200),
});
export type ListQuery = z.infer<typeof listQuerySchema>;

/** Turns a zod error into one readable message. */
export function formatZodError(error: z.ZodError): string {
  return error.issues
    .map((i) => (i.path.length ? `${i.path.join(".")}: ${i.message}` : i.message))
    .join("; ");
}

export const createOutfitSchema = z.object({
  personImageId: idSchema,
  itemImageIds: z
    .array(idSchema)
    .min(1, "Ən azı bir əşya şəkli seçin")
    .max(8, "Ən çox 8 əşya şəkli göndərmək olar"),
});
export type CreateOutfitBodyInput = z.infer<typeof createOutfitSchema>;

import { z } from "zod";
import { PlatformSchema } from "./ad.js";

export const DEFAULT_LOCAL_PLATFORMS = ["meta", "google", "linkedin"] as const;
export const ALL_PLATFORMS = ["meta", "google", "linkedin", "tiktok"] as const;
export const HARD_LOCAL_LIMIT_PER_PLATFORM = 200;

export const ActiveFilterSchema = z.enum(["active", "inactive", "all"]);
export type ActiveFilter = z.infer<typeof ActiveFilterSchema>;

export const MediaFilterSchema = z.enum(["image", "video", "text"]);
export type MediaFilter = z.infer<typeof MediaFilterSchema>;

export const OutputFormatSchema = z.enum(["table", "json", "jsonl", "csv", "md"]);
export type OutputFormat = z.infer<typeof OutputFormatSchema>;

export const SearchQuerySchema = z.object({
  query: z.string().min(1),
  platform: PlatformSchema,
  country: z.string().default("US"),
  active: ActiveFilterSchema.default("active"),
  since: z.string().optional(),
  until: z.string().optional(),
  media: z.array(MediaFilterSchema).optional(),
  advertiserId: z.string().optional(),
  limit: z.number().int().positive().max(1000).default(50),
  cursor: z.string().optional(),
  includeRaw: z.boolean().default(false),
});
export type SearchQuery = z.infer<typeof SearchQuerySchema>;

export const AdRefSchema = z.object({
  id: z.string().min(1),
  platform: PlatformSchema,
  advertiserId: z.string().optional(),
  url: z.string().url().optional(),
  includeRaw: z.boolean().default(false),
});
export type AdRef = z.infer<typeof AdRefSchema>;

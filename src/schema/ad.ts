import { z } from "zod";

export const PlatformSchema = z.enum(["meta", "google", "linkedin", "tiktok"]);
export type Platform = z.infer<typeof PlatformSchema>;

export const AdStatusSchema = z.enum(["active", "inactive", "unknown"]);
export type AdStatus = z.infer<typeof AdStatusSchema>;

export const MediaKindSchema = z.enum(["image", "video", "other"]);
export type MediaKind = z.infer<typeof MediaKindSchema>;

export const CreativeTypeSchema = z.enum(["image", "video", "text", "carousel", "unknown"]);
export type CreativeType = z.infer<typeof CreativeTypeSchema>;

export const ProviderIdSchema = z.enum(["local", "socialfetch"]);
export type ProviderId = z.infer<typeof ProviderIdSchema>;

export const MediaItemSchema = z.object({
  url: z.string().url(),
  kind: MediaKindSchema,
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
});
export type MediaItem = z.infer<typeof MediaItemSchema>;

export const CreativeSchema = z.object({
  type: CreativeTypeSchema,
  headline: z.string().optional(),
  body: z.string().optional(),
  cta: z.string().optional(),
  landingUrl: z.string().optional(),
  media: z.array(MediaItemSchema).default([]),
});
export type Creative = z.infer<typeof CreativeSchema>;

export const AdvertiserSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  platform: PlatformSchema.optional(),
  pageUrl: z.string().optional(),
  verified: z.boolean().optional(),
  country: z.string().optional(),
  adCount: z.number().int().nonnegative().optional(),
});
export type Advertiser = z.infer<typeof AdvertiserSchema>;

export const TargetingSchema = z.object({
  countries: z.array(z.string()).default([]),
  ageMin: z.number().int().nonnegative().optional(),
  ageMax: z.number().int().nonnegative().optional(),
  genders: z.array(z.string()).optional(),
  platforms: z.array(z.string()).optional(),
});
export type Targeting = z.infer<typeof TargetingSchema>;

export const ReachRangeSchema = z.object({
  lower: z.number().nonnegative().optional(),
  upper: z.number().nonnegative().optional(),
  region: z.string().optional(),
});
export type ReachRange = z.infer<typeof ReachRangeSchema>;

export const SpendRangeSchema = z.object({
  lower: z.number().nonnegative().optional(),
  upper: z.number().nonnegative().optional(),
  currency: z.string().optional(),
});
export type SpendRange = z.infer<typeof SpendRangeSchema>;

export const AdSourceSchema = z.object({
  provider: ProviderIdSchema,
  fetchedAt: z.string().datetime(),
  schemaVersion: z.literal(1),
});
export type AdSource = z.infer<typeof AdSourceSchema>;

export const AdSchema = z.object({
  id: z.string().min(1),
  platform: PlatformSchema,
  libraryUrl: z.string().url(),
  advertiser: z.object({
    id: z.string().min(1),
    name: z.string().min(1),
    pageUrl: z.string().optional(),
    verified: z.boolean().optional(),
  }),
  status: AdStatusSchema,
  startedAt: z.string().optional(),
  endedAt: z.string().optional(),
  firstSeenAt: z.string().datetime(),
  lastSeenAt: z.string().datetime(),
  creatives: z.array(CreativeSchema).default([]),
  targeting: TargetingSchema.optional(),
  reach: ReachRangeSchema.optional(),
  spend: SpendRangeSchema.optional(),
  source: AdSourceSchema,
  raw: z.unknown().optional(),
});
export type Ad = z.infer<typeof AdSchema>;

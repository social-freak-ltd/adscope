import type { Platform } from "../schema/ad.js";

export const PLATFORM_NAMES: Record<Platform, string> = {
  meta: "Meta",
  google: "Google",
  linkedin: "LinkedIn",
  tiktok: "TikTok",
};

export const LIBRARY_NAMES: Record<Platform, string> = {
  meta: "Meta Ad Library",
  google: "Google Ads Transparency Center",
  linkedin: "LinkedIn Ad Library",
  tiktok: "TikTok Ad Library",
};

/** "Meta", "Meta and Google", "Meta, Google and LinkedIn". */
export function joinNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

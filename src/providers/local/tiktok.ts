import { type DoctorCheckResult, NeedsCloudError, type SupportInfo } from "../../core/provider.js";

export const support: SupportInfo = {
  level: "cloud-only",
  reason:
    "TikTok Ad Library requires a captcha challenge before returning results (since Nov 2026). adscope does not solve captchas.",
};

export function unavailable(): never {
  throw new NeedsCloudError("tiktok", support.reason);
}

export function doctor(): DoctorCheckResult {
  return { platform: "tiktok", reachable: false, latencyMs: 0, detail: support.reason };
}

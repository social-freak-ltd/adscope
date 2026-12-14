import { defineCommand } from "citty";
import { toAdRef } from "../core/detect.js";
import { formatAds, resolveFormat, resolveOutPath, writeOutput } from "../core/output.js";
import { runGetAd } from "../core/run.js";
import {
  type Args,
  globalArgs,
  outputArgs,
  platformArg,
  print,
  readFormat,
  readOut,
  readPlatforms,
  readSettings,
  readText,
  usageError,
  warn,
  withInterrupt,
} from "./shared.js";

export const adCommand = defineCommand({
  meta: { name: "ad", description: "Show one ad in full" },
  args: {
    ad: { type: "positional", description: "Ad library link, or an id with -p", required: false },
    ...platformArg,
    raw: { type: "boolean", description: "Keep the library's own record" },
    ...outputArgs,
    ...globalArgs,
  },
  async run({ args: parsed }) {
    const args = parsed as unknown as Args;
    const text = readText(args, "which ad, by its ad library link");
    const platforms = readPlatforms(args);
    if (platforms && platforms.length > 1) throw usageError("One ad is on one platform.");
    const ref = toAdRef(text, platforms?.[0], args.raw === true);
    const settings = readSettings(args);
    const out = readOut(args);
    // A table can't hold a whole ad, so a person gets the readable report instead.
    const format =
      readFormat(args) ??
      (!out && process.stdout.isTTY ? "md" : resolveFormat({ out, isTty: false }));

    const { ad, creditsUsed } = await withInterrupt((signal) =>
      runGetAd(ref, { ...settings, signal }),
    );
    const rendered = formatAds([ad], format, {
      title: `${ad.advertiser.name}: ad ${ad.id}`,
      columns: process.stdout.columns,
    });
    if (out) {
      const path = await resolveOutPath(out, `ad ${ad.platform} ${ad.id}`, format);
      await writeOutput(path, rendered);
      if (args["json-errors"] !== true) warn(`1 ad saved to ${path}`);
    } else {
      print(rendered);
    }
    if (creditsUsed > 0 && args["json-errors"] !== true) {
      warn(`Used ${creditsUsed} Social Fetch ${creditsUsed === 1 ? "credit" : "credits"}.`);
    }
  },
});

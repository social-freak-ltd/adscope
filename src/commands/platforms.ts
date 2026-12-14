import { defineCommand } from "citty";
import { loadLocalProvider } from "../core/load-local.js";
import { formatTable, resolveFormat } from "../core/output.js";
import { LIBRARY_NAMES } from "../core/platform-names.js";
import { createSocialFetchProvider } from "../providers/socialfetch/index.js";
import { ALL_PLATFORMS } from "../schema/query.js";
import { type Args, globalArgs, outputArgs, print, readFormat } from "./shared.js";

export const platformsCommand = defineCommand({
  meta: { name: "platforms", description: "What works locally, what needs the cloud, and why" },
  args: { format: outputArgs.format, ...globalArgs },
  async run({ args: parsed }) {
    const args = parsed as unknown as Args;
    const local = await loadLocalProvider();
    const cloud = createSocialFetchProvider();
    const rows = ALL_PLATFORMS.map((platform) => ({
      platform,
      local: local.supports(platform),
      cloud: cloud.supports(platform),
    }));
    const format = resolveFormat({
      format: readFormat(args),
      isTty: process.stdout.isTTY === true,
    });
    if (format === "json") return print(`${JSON.stringify(rows, null, 2)}\n`);
    if (format === "jsonl") return print(rows.map((row) => `${JSON.stringify(row)}\n`).join(""));
    print(
      formatTable(
        ["LIBRARY", "LOCAL", "CLOUD", "WHY"],
        rows.map((row) => [
          LIBRARY_NAMES[row.platform],
          row.local.level === "cloud-only" ? "no" : row.local.level,
          row.cloud.level,
          [row.local.reason, row.local.localNote].filter(Boolean).join(" "),
        ]),
      ),
    );
  },
});

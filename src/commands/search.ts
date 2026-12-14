import { defineCommand } from "citty";
import { createJobs } from "../core/run.js";
import {
  type Args,
  executeRun,
  filterArgs,
  globalArgs,
  noteLocalLimit,
  outputArgs,
  platformArg,
  platformsOrDefault,
  readFilters,
  readSettings,
  readText,
} from "./shared.js";

export const searchCommand = defineCommand({
  meta: { name: "search", description: "Search ads by keyword or advertiser name" },
  args: {
    query: { type: "positional", description: "What to search for", required: false },
    ...platformArg,
    ...filterArgs,
    ...outputArgs,
    ...globalArgs,
  },
  async run({ args: parsed }) {
    const args = parsed as unknown as Args;
    const query = readText(args, 'what to search for, such as `adscope search "nike"`');
    const settings = readSettings(args);
    noteLocalLimit(args, settings);
    await executeRun({
      args,
      settings,
      label: `search ${query}`,
      jobs: createJobs(
        { query, ...readFilters(args) },
        platformsOrDefault(args),
        settings.provider,
      ),
    });
  },
});

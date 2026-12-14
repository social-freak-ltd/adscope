import { defineCommand } from "citty";
import { diffAds } from "../core/diff.js";
import { formatDiff, readSnapshot, resolveFormat, writeOutput } from "../core/output.js";
import {
  type Args,
  globalArgs,
  outputArgs,
  print,
  readFormat,
  readOut,
  usageError,
  warn,
} from "./shared.js";

export const diffCommand = defineCommand({
  meta: { name: "diff", description: "Compare two saved files: new, stopped and changed ads" },
  args: {
    old: { type: "positional", description: "The earlier file", required: false },
    new: { type: "positional", description: "The later file", required: false },
    ...outputArgs,
    ...globalArgs,
  },
  async run({ args: parsed }) {
    const args = parsed as unknown as Args;
    const [before, after, extra] = args._;
    if (!before || !after || extra) {
      throw usageError("Give two files: adscope diff <old.jsonl> <new.jsonl>");
    }
    const out = readOut(args);
    const format = resolveFormat({
      format: readFormat(args),
      out,
      isTty: process.stdout.isTTY === true,
    });
    const diff = diffAds(await readSnapshot(before), await readSnapshot(after));
    const text = formatDiff(diff, format);
    if (!out) return print(text);
    await writeOutput(out, text);
    warn(`Saved to ${out}`);
  },
});

import { defineCommand } from "citty";
import { CheckpointStore } from "../core/checkpoint.js";
import {
  type Args,
  executeRun,
  globalArgs,
  outputArgs,
  readSettings,
  usageError,
  warn,
} from "./shared.js";

export const resumeCommand = defineCommand({
  meta: { name: "resume", description: "Carry on a run that was paused by a block" },
  args: {
    run: { type: "positional", description: "The run id adscope printed", required: false },
    ...outputArgs,
    ...globalArgs,
  },
  async run({ args: parsed }) {
    const args = parsed as unknown as Args;
    const store = new CheckpointStore();
    const [id] = args._;
    if (!id) {
      const paused = (await store.list()).filter((run) =>
        run.platforms.some((job) => job.status !== "done"),
      );
      const lines = paused.map((run) => `  ${run.id}  ${run.label}  ${run.updatedAt}`);
      throw usageError(
        lines.length > 0
          ? `Say which run to resume:\n${lines.join("\n")}`
          : "There are no paused runs in this folder.",
      );
    }
    const resumed = await store.load(id);
    if (resumed.platforms.every((job) => job.status === "done")) {
      warn(`Run ${id} already finished.`);
      return;
    }
    await executeRun({
      args,
      settings: readSettings(args),
      label: resumed.label,
      jobs: resumed.platforms,
      resumed,
    });
  },
});

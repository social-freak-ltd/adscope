#!/usr/bin/env node
import { runCli } from "./commands/main.js";

// `adscope search nike | head` closes the pipe early, which isn't an error.
process.stdout.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code === "EPIPE") process.exit(0);
  throw error;
});

await runCli(process.argv.slice(2));

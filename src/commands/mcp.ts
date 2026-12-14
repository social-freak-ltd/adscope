import { defineCommand } from "citty";
import { startMcpServer } from "../mcp/server.js";
import { type Args, globalArgs, readSettings } from "./shared.js";

export const mcpCommand = defineCommand({
  meta: { name: "mcp", description: "Run the MCP server for Claude, Cursor and other agents" },
  args: globalArgs,
  async run({ args: parsed }) {
    const args = parsed as unknown as Args;
    await startMcpServer(readSettings(args), { hints: args.hints !== false });
  },
});

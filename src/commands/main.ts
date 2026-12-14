import {
  type ArgsDef,
  type CommandDef,
  defineCommand,
  parseArgs,
  renderUsage,
  runCommand,
} from "citty";
import { VERSION } from "../core/version.js";
import { adCommand } from "./ad.js";
import { advertiserCommand } from "./advertiser.js";
import { diffCommand } from "./diff.js";
import { doctorCommand } from "./doctor.js";
import { mcpCommand } from "./mcp.js";
import { platformsCommand } from "./platforms.js";
import { resumeCommand } from "./resume.js";
import { searchCommand } from "./search.js";
import { type Args, EXIT, globalArgs, print, reportError, usageError, warn } from "./shared.js";
import { watchCommand } from "./watch.js";

// Each command has its own argument types, which a single map can't express.
// biome-ignore lint/suspicious/noExplicitAny: see above
export const commands: Record<string, CommandDef<any>> = {
  search: searchCommand,
  advertiser: advertiserCommand,
  ad: adCommand,
  watch: watchCommand,
  diff: diffCommand,
  resume: resumeCommand,
  doctor: doctorCommand,
  platforms: platformsCommand,
  mcp: mcpCommand,
};

const main = defineCommand({
  meta: {
    name: "adscope",
    version: VERSION,
    description: "Search Meta, Google, LinkedIn and TikTok ad libraries. Free, local, no API key",
  },
  subCommands: commands,
});

/** Runs one command line. Sets `process.exitCode` and never throws. */
export async function runCli(argv: string[]): Promise<void> {
  const { name, rest } = splitCommand(argv);
  const command = name === undefined ? undefined : commands[name];
  let args: Pick<Args, string> = {};
  try {
    if (rest.includes("--version") || rest.includes("-v")) return print(`${VERSION}\n`);
    if (rest.includes("--help") || rest.includes("-h") || name === undefined || name === "help") {
      return print(`${await (command ? renderUsage(command, main) : renderUsage(main))}\n`);
    }
    if (!command) {
      throw usageError(
        `There is no command "${name}". The commands are ${Object.keys(commands).join(", ")}.`,
      );
    }
    const definition = (command.args ?? {}) as ArgsDef;
    args = parseArgs(rest, definition) as Pick<Args, string>;
    checkFlags(rest, definition);
    await runCommand(command, { rawArgs: rest });
  } catch (error) {
    reportError(error, args);
    if (process.exitCode === EXIT.usage && args["json-errors"] !== true) {
      warn(`Try: adscope ${command ? `${name} ` : ""}--help`);
    }
  }
}

/**
 * Finds the command, and keeps global flags written before it, so that
 * `adscope --provider socialfetch search nike` works like the usual order.
 */
export function splitCommand(argv: string[]): { name?: string; rest: string[] } {
  const takesValue = valueFlags(globalArgs);
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i] ?? "";
    if (!token.startsWith("-")) {
      return { name: token, rest: [...argv.slice(0, i), ...argv.slice(i + 1)] };
    }
    if (takesValue.has(token)) i++;
  }
  return { rest: argv };
}

/** citty ignores flags it doesn't know, so a typo such as --limt would pass unnoticed. */
function checkFlags(argv: string[], definition: ArgsDef): void {
  const known = new Set<string>();
  for (const [name, arg] of Object.entries(definition)) {
    if (arg.type === "positional") continue;
    known.add(`--${name}`);
    if (arg.type === "boolean") known.add(`--no-${name}`);
    for (const alias of aliases(arg)) known.add(`-${alias}`);
  }
  const takesValue = valueFlags(definition);
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i] ?? "";
    if (token === "--") return;
    if (!/^-{1,2}[a-z]/i.test(token)) continue;
    const flag = token.split("=")[0] ?? token;
    if (!known.has(flag)) throw usageError(`There is no option ${flag} here.`);
    if (takesValue.has(token)) i++;
  }
}

function valueFlags(definition: ArgsDef): Set<string> {
  return new Set(
    Object.entries(definition).flatMap(([name, arg]) =>
      arg.type === "string" ? [`--${name}`, ...aliases(arg).map((alias) => `-${alias}`)] : [],
    ),
  );
}

function aliases(arg: ArgsDef[string]): string[] {
  return "alias" in arg && arg.alias ? [arg.alias].flat() : [];
}

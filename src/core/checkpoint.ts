import { randomBytes } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { AdSchema, PlatformSchema, ProviderIdSchema } from "../schema/ad.js";
import { OutputFormatSchema, SearchQuerySchema } from "../schema/query.js";
import { AdscopeError } from "./provider.js";

export const DEFAULT_RUNS_DIR = join(".adscope", "runs");

export const PlatformJobSchema = z.object({
  platform: PlatformSchema,
  status: z.enum(["pending", "done", "paused", "failed"]).default("pending"),
  query: SearchQuerySchema,
  /** Set when the run lists one advertiser's ads but only its name is known so far. */
  advertiserName: z.string().optional(),
  /** The next page to ask for, and the provider whose cursor it is. */
  cursor: z.string().optional(),
  cursorProvider: ProviderIdSchema.optional(),
  count: z.number().int().nonnegative().default(0),
});
export type PlatformJob = z.infer<typeof PlatformJobSchema>;

export const CheckpointSchema = z.object({
  version: z.literal(1),
  id: z.string(),
  label: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  platforms: z.array(PlatformJobSchema),
  output: z
    .object({ format: OutputFormatSchema.optional(), path: z.string().optional() })
    .default({}),
  /** Kept only while the run can be resumed, so `resume` can drop duplicates and redo files. */
  ads: z.array(AdSchema).default([]),
});
export type Checkpoint = z.infer<typeof CheckpointSchema>;

const RUN_ID = /^[a-f0-9]{4,16}$/;

export class CheckpointStore {
  constructor(readonly dir: string = DEFAULT_RUNS_DIR) {}

  async create(
    input: Pick<Checkpoint, "label" | "platforms"> & Partial<Pick<Checkpoint, "output">>,
  ): Promise<Checkpoint> {
    const taken = new Set(await this.#ids());
    let id = randomBytes(2).toString("hex");
    while (taken.has(id)) id = randomBytes(3).toString("hex");
    const now = new Date().toISOString();
    const checkpoint: Checkpoint = {
      version: 1,
      id,
      label: input.label,
      createdAt: now,
      updatedAt: now,
      platforms: input.platforms,
      output: input.output ?? {},
      ads: [],
    };
    await this.save(checkpoint);
    return checkpoint;
  }

  /** Writes to a temporary file first, so a crash can't leave half a checkpoint behind. */
  async save(checkpoint: Checkpoint): Promise<void> {
    checkpoint.updatedAt = new Date().toISOString();
    const path = this.#path(checkpoint.id);
    const temporary = `${path}.${process.pid}.tmp`;
    await mkdir(this.dir, { recursive: true });
    await writeFile(temporary, `${JSON.stringify(checkpoint, null, 2)}\n`);
    try {
      await rename(temporary, path);
    } catch (error) {
      await rm(temporary, { force: true });
      throw error;
    }
  }

  async load(id: string): Promise<Checkpoint> {
    const text = await readFile(this.#path(id), "utf8").catch(() => undefined);
    if (text === undefined) {
      throw new AdscopeError("RUN_NOT_FOUND", `There is no saved run "${id}" in ${this.dir}.`);
    }
    try {
      return CheckpointSchema.parse(JSON.parse(text));
    } catch {
      throw new AdscopeError("RUN_UNREADABLE", `The saved run "${id}" in ${this.dir} is damaged.`);
    }
  }

  /** Newest first. Damaged files are skipped. */
  async list(): Promise<Checkpoint[]> {
    const loaded = await Promise.allSettled((await this.#ids()).map((id) => this.load(id)));
    return loaded
      .flatMap((result) => (result.status === "fulfilled" ? [result.value] : []))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async #ids(): Promise<string[]> {
    const names = await readdir(this.dir).catch(() => [] as string[]);
    return names
      .filter((name) => name.endsWith(".json"))
      .map((name) => name.slice(0, -".json".length))
      .filter((id) => RUN_ID.test(id));
  }

  /** The id ends up in a file path, so anything that isn't a plain run id is refused. */
  #path(id: string): string {
    if (!RUN_ID.test(id)) throw new AdscopeError("RUN_NOT_FOUND", `"${id}" isn't a run id.`);
    return join(this.dir, `${id}.json`);
  }
}

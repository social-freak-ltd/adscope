import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { formatAds } from "../src/core/output.js";
import { BlockedError, SchemaDriftError } from "../src/core/provider.js";
import type { RunSettings } from "../src/core/run.js";
import { createMcpServer } from "../src/mcp/server.js";
import type { SearchQuery } from "../src/schema/query.js";
import { fastGovernor, makeAd, makeProvider } from "./helpers.js";

async function connect(settings: RunSettings = {}, options: { hints?: boolean } = {}) {
  const server = createMcpServer({ governor: fastGovernor(), ...settings }, options);
  const client = new Client({ name: "test", version: "0" });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args });
    const [content] = result.content as { text: string }[];
    return { isError: result.isError === true, text: content?.text ?? "" };
  };
  return { client, call };
}

const failing = (error: Error) =>
  makeProvider("local", {
    // biome-ignore lint/correctness/useYield: it fails before the first ad
    async *searchAds() {
      throw error;
    },
  });

it("offers four read-only tools, and no way to spend credits", async () => {
  const { client } = await connect();
  const { tools } = await client.listTools();
  expect(tools.map((tool) => tool.name)).toEqual([
    "search_ads",
    "get_ad",
    "find_advertiser",
    "diff_ads",
  ]);
  for (const tool of tools) {
    expect(tool.annotations?.readOnlyHint).toBe(true);
    expect(Object.keys(tool.inputSchema.properties ?? {})).not.toContain("provider");
  }
});

it("won't start in cloud mode without a key", () => {
  expect(() => createMcpServer({ provider: "socialfetch" })).toThrow(/API key/);
});

describe("search_ads", () => {
  it("returns ads and what each library did", async () => {
    const queries: SearchQuery[] = [];
    const local = makeProvider("local", {
      async *searchAds(query) {
        queries.push(query);
        yield makeAd("1", query.platform);
      },
    });
    const { call } = await connect({ providers: { local } });
    const { isError, text } = await call("search_ads", { query: "nike", platforms: ["meta"] });
    expect(isError).toBe(false);
    expect(JSON.parse(text)).toMatchObject({
      count: 1,
      creditsUsed: 0,
      platforms: [{ platform: "meta", status: "done" }],
      ads: [{ id: "1", platform: "meta" }],
    });
    expect(queries[0]?.limit).toBe(20);
  });

  it("explains a block, and can keep the hint to itself", async () => {
    const error = new BlockedError({ platform: "meta", message: "HTTP 429", afterCount: 0 });
    const ask = { query: "nike", platforms: ["meta"] };
    const loud = await connect({ providers: { local: failing(error) } });
    const answer = await loud.call("search_ads", ask);
    expect(answer.isError).toBe(true);
    expect(JSON.parse(answer.text).hint).toContain("Meta Ad Library stopped answering this IP");

    const quiet = await connect({ providers: { local: failing(error) } }, { hints: false });
    expect(JSON.parse((await quiet.call("search_ads", ask)).text)).not.toHaveProperty("hint");
  });

  it("reports our own bug without mentioning the cloud", async () => {
    const local = failing(new SchemaDriftError("meta", "changed"));
    const { call } = await connect({ providers: { local } });
    const { text } = await call("search_ads", { query: "nike", platforms: ["meta"] });
    expect(text).toContain("This is our bug");
    expect(text).not.toMatch(/cloud|credits,|API_KEY/);
  });

  it("wants one platform with an advertiser id", async () => {
    const { call } = await connect({ providers: { local: makeProvider("local") } });
    const { isError, text } = await call("search_ads", { query: "nike", advertiser_id: "1" });
    expect(isError).toBe(true);
    expect(text).toContain("one platform");
  });
});

it("get_ad reads a library link", async () => {
  const { call } = await connect({ providers: { local: makeProvider("local") } });
  const url = "https://www.linkedin.com/ad-library/detail/664291126";
  const { text } = await call("get_ad", { ad: url });
  expect(JSON.parse(text).ad).toMatchObject({ id: "664291126", platform: "linkedin" });
  expect((await call("get_ad", { ad: "664291126" })).isError).toBe(true);
});

it("find_advertiser returns ids", async () => {
  const local = makeProvider("local", {
    async *findAdvertisers() {
      yield { id: "15087023444", name: "Nike" };
    },
  });
  const { call } = await connect({ providers: { local } });
  const { text } = await call("find_advertiser", { name: "nike", platforms: ["meta"] });
  expect(JSON.parse(text).advertisers).toEqual([
    { id: "15087023444", name: "Nike", platform: "meta" },
  ]);
});

it("diff_ads compares two files", async () => {
  const dir = await mkdtemp(join(tmpdir(), "adscope-"));
  const [before, after] = [join(dir, "old.jsonl"), join(dir, "new.jsonl")];
  await writeFile(before, formatAds([makeAd("1")], "jsonl"));
  await writeFile(after, formatAds([makeAd("2")], "jsonl"));
  const { call } = await connect();
  const { text } = await call("diff_ads", { old_path: before, new_path: after });
  expect(JSON.parse(text)).toMatchObject({ new: [{ id: "2" }], stopped: [{ id: "1" }] });
  expect((await call("diff_ads", { old_path: "nope", new_path: after })).isError).toBe(true);
});

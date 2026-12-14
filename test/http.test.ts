import http from "node:http";
import type { AddressInfo } from "node:net";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bypassesProxy, createHttpFetch, resolveProxyUrl } from "../src/core/http.js";

const servers: http.Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
  vi.unstubAllEnvs();
});

/** Everything here stays on this machine. */
async function serve(handler: http.RequestListener): Promise<string> {
  const server = http.createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe("createHttpFetch", () => {
  it("says who it is, unless the caller already did", async () => {
    const agents: (string | null)[] = [];
    const send = createHttpFetch({
      fetchImpl: (async (_url: string, init: RequestInit) => {
        agents.push(new Headers(init.headers).get("user-agent"));
        return new Response("ok");
      }) as typeof fetch,
    });
    await send("https://example.com");
    await send("https://example.com", { headers: { "user-agent": "custom" } });
    expect(agents).toEqual([
      "adscope/0.1.0 (+https://github.com/social-freak-ltd/adscope)",
      "custom",
    ]);
  });

  it("gives up after the timeout, even when only the body is slow", async () => {
    const origin = await serve((_request, response) => {
      response.write("first half");
    });
    await expect(createHttpFetch({ timeoutMs: 50 })(origin)).rejects.toMatchObject({
      code: "TIMEOUT",
    });
  });

  it("passes the caller's own cancellation through", async () => {
    const reason = new Error("stopped");
    const send = createHttpFetch({ fetchImpl: async () => new Response("ok") });
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      init.signal?.throwIfAborted();
      return new Response("ok");
    }) as typeof fetch;
    expect((await send("https://example.com")).status).toBe(200);
    await expect(
      createHttpFetch({ fetchImpl })("https://example.com", { signal: AbortSignal.abort(reason) }),
    ).rejects.toBe(reason);
  });

  it("names the host when the network fails", async () => {
    const fetchImpl = async () => {
      throw new TypeError("fetch failed", { cause: { code: "ENOTFOUND" } });
    };
    await expect(createHttpFetch({ fetchImpl })("https://example.com/?q=1")).rejects.toThrow(
      "Couldn't reach example.com (ENOTFOUND).",
    );
  });
});

describe("proxy", () => {
  it("sends requests through it, with its password, and unpacks the answer", async () => {
    const seen: http.IncomingMessage[] = [];
    const proxy = await serve((request, response) => {
      seen.push(request);
      response.writeHead(200, { "content-encoding": "gzip" });
      response.end(gzipSync("through the proxy"));
    });
    const address = proxy.replace("http://", "http://user:p%40ss@");
    const response = await createHttpFetch({ proxyUrl: address })("http://library.example/ads?q=1");
    expect(await response.text()).toBe("through the proxy");
    expect(seen[0]?.url).toBe("http://library.example/ads?q=1");
    expect(seen[0]?.headers.host).toBe("library.example");
    const expected = `Basic ${Buffer.from("user:p@ss").toString("base64")}`;
    expect(seen[0]?.headers["proxy-authorization"]).toBe(expected);
  });

  it("follows redirects, and drops secrets when the host changes", async () => {
    const seen: [string | undefined, unknown][] = [];
    const proxy = await serve((request, response) => {
      seen.push([request.url, request.headers["x-api-key"]]);
      if (request.url === "http://a.example/") {
        response.writeHead(302, { location: "http://b.example/landed" }).end();
      } else {
        response.end("ok");
      }
    });
    const send = createHttpFetch({ proxyUrl: proxy });
    const response = await send("http://a.example/", { headers: { "x-api-key": "secret" } });
    expect(response.url).toBe("http://b.example/landed");
    expect(response.redirected).toBe(true);
    expect(seen).toEqual([
      ["http://a.example/", "secret"],
      ["http://b.example/landed", undefined],
    ]);
  });

  it("opens a tunnel for https, and reports a proxy that refuses it", async () => {
    const asked: (string | undefined)[] = [];
    const proxy = await serve(() => {});
    servers[0]?.on("connect", (request, socket) => {
      asked.push(request.url);
      socket.end("HTTP/1.1 407 Proxy Authentication Required\r\n\r\n");
    });
    await expect(createHttpFetch({ proxyUrl: proxy })("https://library.example/")).rejects.toThrow(
      /407/,
    );
    expect(asked).toEqual(["library.example:443"]);
  });

  it("refuses an address it can't use, without repeating it", () => {
    expect(() => createHttpFetch({ proxyUrl: "socks5://user:hunter2@host" })).toThrow(/socks5/);
    expect(() => createHttpFetch({ proxyUrl: "http://user:hunter2@" })).not.toThrow(/hunter2/);
  });

  it("reads HTTPS_PROXY and NO_PROXY", () => {
    expect(resolveProxyUrl(undefined, { HTTPS_PROXY: "http://env" })).toBe("http://env");
    expect(resolveProxyUrl("http://flag", { HTTPS_PROXY: "http://env" })).toBe("http://flag");
    expect(resolveProxyUrl(undefined, {})).toBeUndefined();
    const env = { NO_PROXY: "localhost, .example.com" };
    expect(bypassesProxy("api.example.com", env)).toBe(true);
    expect(bypassesProxy("notexample.com", env)).toBe(false);
  });
});

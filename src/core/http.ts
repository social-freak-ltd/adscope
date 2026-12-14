import http from "node:http";
import https from "node:https";
import type { Socket } from "node:net";
import tls from "node:tls";
import { brotliDecompressSync, gunzipSync, inflateRawSync, inflateSync } from "node:zlib";
import { AdscopeError } from "./provider.js";
import { USER_AGENT } from "./version.js";

export const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_REDIRECTS = 10;
const NULL_BODY_STATUSES = new Set([204, 205, 304]);

export interface HttpOptions {
  timeoutMs?: number;
  /** An http:// or https:// proxy. HTTPS requests tunnel through it with CONNECT. */
  proxyUrl?: string;
  /** Replaces the network, for offline tests. The proxy is ignored when this is set. */
  fetchImpl?: typeof fetch;
  /** Receives one line per request. Headers are left out, because they can hold a key. */
  log?: (line: string) => void;
}

/**
 * A fetch with a timeout, an honest User-Agent and proxy support. The body is read before it
 * resolves, so the timeout covers the whole exchange and "one request in flight" holds.
 */
export function createHttpFetch(options: HttpOptions = {}): typeof fetch {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const proxy = options.fetchImpl ? undefined : parseProxy(options.proxyUrl);

  return async (input, init) => {
    const request = new Request(input, init);
    if (!request.headers.has("user-agent")) request.headers.set("user-agent", USER_AGENT);
    const { hostname } = new URL(request.url);
    const timeout = AbortSignal.timeout(timeoutMs);
    const send =
      options.fetchImpl ??
      (proxy && !bypassesProxy(hostname) ? proxyFetch(proxy) : globalThis.fetch);

    const startedAt = Date.now();
    try {
      const response = await send(request.url, {
        method: request.method,
        headers: request.headers,
        body: request.body ? await request.arrayBuffer() : undefined,
        redirect: request.redirect,
        signal: AbortSignal.any([request.signal, timeout]),
      });
      const body = NULL_BODY_STATUSES.has(response.status) ? null : await response.arrayBuffer();
      const taken = Date.now() - startedAt;
      options.log?.(`${request.method} ${request.url} -> ${response.status} (${taken} ms)`);
      return buildResponse(response.status, response.headers, body, {
        url: response.url || request.url,
        redirected: response.redirected,
      });
    } catch (error) {
      if (request.signal.aborted) throw request.signal.reason;
      if (timeout.aborted) {
        const seconds = Math.round(timeoutMs / 1000);
        throw new AdscopeError("TIMEOUT", `${hostname} didn't answer within ${seconds} s.`);
      }
      if (error instanceof AdscopeError) throw error;
      throw new AdscopeError("NETWORK", `Couldn't reach ${hostname} (${networkReason(error)}).`);
    }
  };
}

/** The proxy to use: an explicit one first, then HTTPS_PROXY. There is no rotation. */
export function resolveProxyUrl(
  explicit: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  return explicit || env.HTTPS_PROXY || env.https_proxy || undefined;
}

export function bypassesProxy(hostname: string, env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.NO_PROXY ?? env.no_proxy ?? "")
    .toLowerCase()
    .split(/[\s,]+/)
    .map((entry) => entry.replace(/^\*?\./, ""))
    .filter(Boolean)
    .some((entry) => entry === "*" || hostname === entry || hostname.endsWith(`.${entry}`));
}

/** `new Response` refuses statuses above 599, and LinkedIn answers bots with 999. */
function buildResponse(
  status: number,
  headers: Headers,
  body: ArrayBuffer | Uint8Array<ArrayBuffer> | null,
  meta: { url: string; redirected: boolean },
): Response {
  const response = new Response(body, {
    status: status >= 200 && status <= 599 ? status : 200,
    headers,
  });
  Object.defineProperties(response, {
    status: { value: status },
    ok: { value: status >= 200 && status < 300 },
    url: { value: meta.url },
    redirected: { value: meta.redirected },
  });
  return response;
}

function networkReason(error: unknown): string {
  const cause = error instanceof Error && error.cause !== undefined ? error.cause : error;
  if (cause && typeof cause === "object" && "code" in cause && typeof cause.code === "string") {
    return cause.code;
  }
  return cause instanceof Error ? cause.message : "unknown network error";
}

function parseProxy(value: string | undefined): URL | undefined {
  if (!value) return undefined;
  let url: URL;
  try {
    url = new URL(value.includes("://") ? value : `http://${value}`);
  } catch {
    // The value may hold a password, so it isn't repeated here.
    throw new AdscopeError("BAD_PROXY", "The proxy address isn't a valid URL.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new AdscopeError(
      "BAD_PROXY",
      `adscope supports http:// and https:// proxies, not ${url.protocol}//.`,
    );
  }
  return url;
}

/** Node's fetch ignores HTTPS_PROXY by default, so the tunnel is built here, dependency-free. */
function proxyFetch(proxy: URL): typeof fetch {
  return async (input, init) => {
    const signal = init?.signal ?? undefined;
    let request = new Request(input, init);

    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const body = request.body ? Buffer.from(await request.arrayBuffer()) : undefined;
      const incoming = await sendThroughProxy(proxy, request, body, signal);
      const location = incoming.headers.get("location");
      const redirects = [301, 302, 303, 307, 308].includes(incoming.status) && location;
      if (!redirects || request.redirect === "manual") {
        return buildResponse(incoming.status, incoming.headers, incoming.body, {
          url: request.url,
          redirected: hop > 0,
        });
      }
      if (request.redirect === "error") throw new Error("unexpected redirect");
      request = nextRequest(request, new URL(location, request.url), incoming.status, body);
    }
    throw new Error("too many redirects");
  };
}

function nextRequest(request: Request, target: URL, status: number, body?: Buffer): Request {
  const headers = new Headers(request.headers);
  if (target.origin !== new URL(request.url).origin) {
    for (const name of ["authorization", "cookie", "x-api-key"]) headers.delete(name);
  }
  const becomesGet =
    (status === 303 && request.method !== "HEAD") ||
    ((status === 301 || status === 302) && request.method === "POST");
  if (becomesGet) headers.delete("content-type");
  return new Request(target, {
    method: becomesGet ? "GET" : request.method,
    headers,
    body: becomesGet || !body ? undefined : new Uint8Array(body),
    redirect: request.redirect,
  });
}

interface Incoming {
  status: number;
  headers: Headers;
  body: Uint8Array<ArrayBuffer> | null;
}

async function sendThroughProxy(
  proxy: URL,
  request: Request,
  body: Buffer | undefined,
  signal: AbortSignal | undefined,
): Promise<Incoming> {
  const target = new URL(request.url);
  const headers: Record<string, string> = Object.fromEntries(request.headers);
  headers["accept-encoding"] ??= "gzip, deflate, br";
  if (body) headers["content-length"] = String(body.byteLength);
  const common = { method: request.method, agent: false as const, signal };

  let outgoing: http.ClientRequest;
  if (target.protocol === "https:") {
    const socket = await openTunnel(proxy, target, signal);
    outgoing = https.request({
      ...common,
      host: target.hostname,
      port: Number(target.port) || 443,
      path: target.pathname + target.search,
      headers,
      createConnection: () => tls.connect({ socket, servername: target.hostname }),
    });
  } else {
    outgoing = proxyClient(proxy).request({
      ...common,
      host: proxy.hostname,
      port: proxyPort(proxy),
      path: target.href,
      headers: { ...headers, host: target.host, ...proxyAuth(proxy) },
    });
  }

  return new Promise((resolve, reject) => {
    outgoing.on("error", reject);
    outgoing.on("response", (message) => {
      const chunks: Buffer[] = [];
      message.on("data", (chunk: Buffer) => chunks.push(chunk));
      message.on("error", reject);
      message.on("end", () => {
        try {
          resolve(readMessage(message, Buffer.concat(chunks)));
        } catch (error) {
          reject(error);
        }
      });
    });
    outgoing.end(body);
  });
}

function openTunnel(proxy: URL, target: URL, signal: AbortSignal | undefined): Promise<Socket> {
  const authority = `${target.hostname}:${target.port || 443}`;
  return new Promise((resolve, reject) => {
    const connect = proxyClient(proxy).request({
      host: proxy.hostname,
      port: proxyPort(proxy),
      method: "CONNECT",
      path: authority,
      headers: { host: authority, ...proxyAuth(proxy) },
      agent: false,
      signal,
    });
    connect.on("error", reject);
    connect.on("connect", (response, socket) => {
      if (response.statusCode === 200) return resolve(socket as Socket);
      socket.destroy();
      reject(new Error(`the proxy answered HTTP ${response.statusCode}`));
    });
    connect.end();
  });
}

function proxyClient(proxy: URL): typeof http | typeof https {
  return proxy.protocol === "https:" ? https : http;
}

function proxyPort(proxy: URL): number {
  return Number(proxy.port) || (proxy.protocol === "https:" ? 443 : 80);
}

function proxyAuth(proxy: URL): Record<string, string> {
  if (!proxy.username) return {};
  const pair = `${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`;
  return { "proxy-authorization": `Basic ${Buffer.from(pair).toString("base64")}` };
}

function readMessage(message: http.IncomingMessage, raw: Buffer): Incoming {
  const headers = new Headers();
  for (let i = 0; i < message.rawHeaders.length; i += 2) {
    headers.append(message.rawHeaders[i] ?? "", message.rawHeaders[i + 1] ?? "");
  }
  const body = raw.byteLength > 0 ? decode(raw, headers.get("content-encoding")) : raw;
  headers.delete("content-encoding");
  headers.delete("content-length");
  const status = message.statusCode ?? 502;
  return { status, headers, body: NULL_BODY_STATUSES.has(status) ? null : new Uint8Array(body) };
}

function decode(raw: Buffer, encoding: string | null): Buffer {
  switch (encoding?.trim().toLowerCase()) {
    case "gzip":
    case "x-gzip":
      return gunzipSync(raw);
    case "br":
      return brotliDecompressSync(raw);
    case "deflate":
      // Some servers send raw deflate under this name. A zlib header starts with 0x78.
      return raw[0] === 0x78 ? inflateSync(raw) : inflateRawSync(raw);
    default:
      return raw;
  }
}

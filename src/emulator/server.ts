// Minimal loopback static server for the "template" load mode.
import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, join, normalize, resolve, sep } from "node:path";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
};

export interface StaticServer {
  origin: string;
  /** Serve `body` at `urlPath` instead of the file on disk. */
  setOverride(urlPath: string, body: string): void;
  close(): Promise<void>;
}

/** Serve files under `root` on 127.0.0.1. `overrides` maps URL paths to in-memory bodies. */
export async function serveDirectory(root: string, initialOverrides: Record<string, string> = {}): Promise<StaticServer> {
  const overrides: Record<string, string> = { ...initialOverrides };
  const base = resolve(root);
  const server: Server = createServer((req, res) => {
    const urlPath = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
    res.setHeader("cache-control", "no-store");
    if (urlPath in overrides) {
      res.writeHead(200, { "content-type": TYPES[extname(urlPath).toLowerCase()] ?? "text/html; charset=utf-8" });
      res.end(overrides[urlPath]);
      return;
    }
    const path = normalize(join(base, urlPath));
    if (path !== base && !path.startsWith(base + sep)) {
      res.writeHead(403).end();
      return;
    }
    if (!existsSync(path) || !statSync(path).isFile()) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { "content-type": TYPES[extname(path).toLowerCase()] ?? "application/octet-stream" });
    createReadStream(path).pipe(res);
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    setOverride: (urlPath, body) => {
      overrides[urlPath] = body;
    },
    close: () => new Promise<void>((ok) => server.close(() => ok())),
  };
}

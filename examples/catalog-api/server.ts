/**
 * The sample backend ContractKeeper watches.
 *
 * Deliberately ordinary: no framework, no magic, a few JSON GET endpoints.
 * Its own unit tests keep passing when a field is renamed, which is the whole
 * point of the demo: green CI, broken consumer.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { inventory, orders, products } from "./data.js";

export interface CatalogServerOptions {
  port?: number;
  host?: string;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload).toString(),
    "cache-control": "no-store"
  });
  res.end(payload);
}

export function createCatalogServer(): Server {
  return createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname.replace(/\/+$/, "") || "/";

    if (req.method !== "GET") {
      sendJson(res, 405, { error: "method_not_allowed" });
      return;
    }

    if (path === "/health") {
      sendJson(res, 200, { status: "ok" });
      return;
    }

    if (path === "/api/products") {
      sendJson(res, 200, { products });
      return;
    }

    const productMatch = /^\/api\/products\/([^/]+)$/.exec(path);
    if (productMatch) {
      const product = products.find((p) => p.id === productMatch[1]);
      if (!product) {
        sendJson(res, 404, { error: "not_found" });
        return;
      }
      sendJson(res, 200, product);
      return;
    }

    if (path === "/api/inventory") {
      sendJson(res, 200, { items: inventory });
      return;
    }

    const orderMatch = /^\/api\/orders\/([^/]+)$/.exec(path);
    if (orderMatch) {
      const order = orders.find((o) => o.id === orderMatch[1]);
      if (!order) {
        sendJson(res, 404, { error: "not_found" });
        return;
      }
      sendJson(res, 200, order);
      return;
    }

    sendJson(res, 404, { error: "not_found" });
  });
}

export async function startCatalogServer(options: CatalogServerOptions = {}): Promise<{ server: Server; port: number; close: () => Promise<void> }> {
  const server = createCatalogServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 0, options.host ?? "127.0.0.1", () => resolve());
  });
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : (options.port ?? 0);
  return {
    server,
    port,
    close: () => new Promise<void>((resolve) => server.close(() => resolve()))
  };
}

const entry = process.argv[1];
if (entry && import.meta.url === new URL(`file://${entry}`).href) {
  const port = Number(process.env.PORT ?? 4310);
  startCatalogServer({ port }).then(({ port: actual }) => {
    console.log(`catalog-api listening on http://127.0.0.1:${actual}`);
  });
}

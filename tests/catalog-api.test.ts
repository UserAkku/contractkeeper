/**
 * The sample backend's own test suite.
 *
 * These pass whether or not the contract is broken: that is the point of the
 * demo. Ordinary CI is green while an existing consumer is broken.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startCatalogServer } from "../examples/catalog-api/server.js";

let server: Awaited<ReturnType<typeof startCatalogServer>>;
let base: string;

beforeAll(async () => {
  server = await startCatalogServer({ port: 0 });
  base = `http://127.0.0.1:${server.port}`;
});

afterAll(async () => {
  await server.close();
});

describe("catalog api", () => {
  it("serves products", async () => {
    const res = await fetch(`${base}/api/products`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { products: unknown[] };
    expect(Array.isArray(body.products)).toBe(true);
    expect(body.products.length).toBeGreaterThan(0);
  });

  it("serves one product", async () => {
    const res = await fetch(`${base}/api/products/p-1001`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { id: string };
    expect(body.id).toBe("p-1001");
  });

  it("serves inventory", async () => {
    const res = await fetch(`${base}/api/inventory`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { items: unknown[] };
    expect(body.items.length).toBe(3);
  });

  it("serves orders", async () => {
    const res = await fetch(`${base}/api/orders/o-5001`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { id: string };
    expect(body.id).toBe("o-5001");
  });

  it("rejects unknown paths", async () => {
    const res = await fetch(`${base}/api/nope`);
    expect(res.status).toBe(404);
  });
});

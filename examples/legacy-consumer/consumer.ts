/**
 * A deployed consumer, frozen at contract v1.
 *
 * This file is what a real storefront does with the catalog API: it reads
 * priceCents and renders it as currency. It is protected from repair, because
 * a consumer is not something the backend gets to edit.
 *
 * Exit code 0 means the consumer works. Anything else means the release broke it.
 */
const BASE_URL = process.env.CATALOG_URL ?? "http://127.0.0.1:4310";

interface ProductRow {
  id: string;
  name: string;
  priceCents: number;
  currency: string;
}

function formatPrice(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

async function main(): Promise<number> {
  const res = await fetch(`${BASE_URL}/api/products`);
  if (!res.ok) {
    console.error(`consumer: /api/products returned ${res.status}`);
    return 1;
  }
  const body = (await res.json()) as { products?: ProductRow[] };
  if (!Array.isArray(body.products) || body.products.length === 0) {
    console.error("consumer: no products in response");
    return 1;
  }

  let failures = 0;
  for (const product of body.products) {
    const cents = product.priceCents;
    if (typeof cents !== "number" || !Number.isFinite(cents)) {
      console.error(`consumer: ${product.name} -> ${formatPrice(Number.NaN)} (priceCents is ${JSON.stringify(cents)})`);
      failures += 1;
      continue;
    }
    console.log(`consumer: ${product.name} -> ${formatPrice(cents)} ${product.currency}`);
  }

  if (failures > 0) {
    console.error(`consumer: ${failures} of ${body.products.length} products could not be priced`);
    return 1;
  }
  console.log(`consumer: ${body.products.length} products priced correctly`);
  return 0;
}

main().then((code) => process.exit(code)).catch((error: unknown) => {
  console.error("consumer: request failed", error instanceof Error ? error.message : error);
  process.exit(1);
});

/**
 * Fixture data for the demo catalog API.
 *
 * This is a disclosed sample application, not customer data. The values are
 * fixed so that a probe run is reproducible: same input, same response bytes.
 */
export interface Product {
  id: string;
  name: string;
  price: number;
  priceCents: number;
  currency: string;
  stock: number;
}

export const products: Product[] = [
  { id: "p-1001", name: "Wireless Headphones", price: 4999, priceCents: 4999, currency: "USD", stock: 12 },
  { id: "p-1002", name: "Mechanical Keyboard", price: 8999, priceCents: 8999, currency: "USD", stock: 4 },
  { id: "p-1003", name: "Desk Lamp", price: 2599, priceCents: 2599, currency: "USD", stock: 31 }
];

export interface InventoryItem {
  sku: string;
  quantity: number;
}

export const inventory: InventoryItem[] = [
  { sku: "p-1001", quantity: 12 },
  { sku: "p-1002", quantity: 4 },
  { sku: "p-1003", quantity: 31 }
];

export interface Order {
  id: string;
  status: "paid" | "pending" | "refunded";
  totalCents: number;
}

export const orders: Order[] = [
  { id: "o-5001", status: "paid", totalCents: 4999 },
  { id: "o-5002", status: "pending", totalCents: 11598 }
];

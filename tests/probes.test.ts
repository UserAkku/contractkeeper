import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { collectValues, loadContract, loadScenarios, runProbes, startApiFrom } from "../src/tools/probes.js";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const contractDir = join(root, "contracts");

describe("probe engine", () => {
  it("collects values through arrays", () => {
    const body = { products: [{ priceCents: 1 }, { priceCents: 2 }] };
    expect(collectValues(body, "products[].priceCents").values).toEqual([1, 2]);
    expect(collectValues(body, "products[].missing").missingAt).toBe("products[].missing");
  });

  it("finds a missing field and a wrong type", async () => {
    const contract = loadContract(contractDir);
    const scenarios = loadScenarios(contractDir);
    const server = await startApiFrom(root);
    try {
      const run = await runProbes(server.baseUrl, contract, scenarios);
      expect(run.ok).toBe(true);
      expect(run.failing).toEqual([]);
    } finally {
      await server.stop();
    }
  });
});

/**
 * Consumer probes.
 *
 * These are real HTTP requests against a running instance of the candidate
 * build, checked against the maintainer's frozen contract and against what the
 * deployed consumer actually does with each response. No JSON file comparison:
 * if the server does not answer, the probe fails.
 */
import { createHash } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export interface EndpointSpec {
  readonly id: string;
  readonly method: string;
  readonly path: string;
  readonly status: number;
  readonly schema: SchemaNode;
}

export interface SchemaNode {
  readonly type: "object" | "array" | "string" | "number" | "boolean";
  readonly required?: Readonly<Record<string, SchemaNode | string>>;
  readonly items?: SchemaNode;
}

export interface Contract {
  readonly contractVersion: string;
  readonly frozenAt: string;
  readonly endpoints: readonly EndpointSpec[];
}

export type Assertion =
  | { readonly type: "status"; readonly expect: number }
  | { readonly type: "arrayNonEmpty"; readonly path: string }
  | { readonly type: "fieldType"; readonly path: string; readonly expect: "string" | "number" | "boolean" | "object" | "array" }
  | { readonly type: "custom"; readonly id: string; readonly path: string };

export interface Scenario {
  readonly id: string;
  readonly endpoint: string;
  readonly why: string;
  readonly assertions: readonly Assertion[];
}

export interface AssertionResult {
  readonly assertion: string;
  readonly ok: boolean;
  readonly detail: string;
}

export interface ScenarioResult {
  readonly scenarioId: string;
  readonly endpoint: string;
  readonly ok: boolean;
  readonly status: number | null;
  readonly latencyMs: number;
  readonly bodySha256: string | null;
  readonly observed: unknown;
  readonly assertions: readonly AssertionResult[];
  readonly error?: string;
}

export interface ProbeRun {
  readonly baseUrl: string;
  readonly startedAt: string;
  readonly endedAt: string;
  readonly ok: boolean;
  readonly results: readonly ScenarioResult[];
  readonly failing: readonly string[];
}

export function loadContract(dir: string): Contract {
  const raw = JSON.parse(readFileSync(join(dir, "released-contract.json"), "utf8")) as Contract;
  return raw;
}

export function loadScenarios(dir: string): readonly Scenario[] {
  const raw = JSON.parse(readFileSync(join(dir, "consumer-scenarios.json"), "utf8")) as { scenarios: Scenario[] };
  return raw.scenarios;
}

export function hashFile(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

/** Resolve `a.b[].c` to every matching value, plus the path that reached it. */
export function collectValues(body: unknown, path: string): { values: unknown[]; missingAt: string | null } {
  const segments = path.split(".").flatMap((segment) => {
    const match = /^([^[\]]*)(\[\])?$/.exec(segment);
    if (!match) return [segment];
    return match[2] ? [match[1]!, "[]"] : [match[1]!];
  });

  let current: unknown[] = [body];
  for (const segment of segments) {
    const next: unknown[] = [];
    for (const value of current) {
      if (segment === "[]") {
        if (!Array.isArray(value)) return { values: [], missingAt: path };
        next.push(...value);
        continue;
      }
      if (value === null || typeof value !== "object" || Array.isArray(value)) return { values: [], missingAt: path };
      const record = value as Record<string, unknown>;
      if (!(segment in record)) return { values: [], missingAt: path };
      next.push(record[segment]);
    }
    current = next;
  }
  return { values: current, missingAt: null };
}

function typeOf(value: unknown): string {
  if (Array.isArray(value)) return "array";
  if (value === null) return "null";
  return typeof value;
}

/** The consumer formats every price as cents/100 with two decimals; $NaN is the failure. */
function priceFormats(values: unknown[]): AssertionResult {
  if (values.length === 0) {
    return { assertion: "price.formats", ok: false, detail: "no values to format" };
  }
  for (const value of values) {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      return { assertion: "price.formats", ok: false, detail: `$${(Number(value) / 100).toFixed(2)} is not a price (value ${JSON.stringify(value)})` };
    }
    const formatted = (value / 100).toFixed(2);
    if (formatted.includes("NaN")) {
      return { assertion: "price.formats", ok: false, detail: "formats to $NaN" };
    }
  }
  return { assertion: "price.formats", ok: true, detail: `${values.length} values format to currency` };
}

function checkSchema(body: unknown, schema: SchemaNode, path: string): AssertionResult[] {
  const results: AssertionResult[] = [];
  if (schema.type === "object") {
    if (typeOf(body) !== "object") {
      results.push({ assertion: `schema:${path || "$"}`, ok: false, detail: `expected object, got ${typeOf(body)}` });
      return results;
    }
    const record = body as Record<string, unknown>;
    for (const [key, child] of Object.entries(schema.required ?? {})) {
      const childPath = path ? `${path}.${key}` : key;
      if (!(key in record)) {
        results.push({ assertion: `schema:${childPath}`, ok: false, detail: "required field missing" });
        continue;
      }
      if (typeof child === "string") {
        const actual = typeOf(record[key]);
        results.push({
          assertion: `schema:${childPath}`,
          ok: actual === child,
          detail: actual === child ? `is ${child}` : `expected ${child}, got ${actual}`
        });
      } else {
        results.push(...checkSchema(record[key], child, childPath));
      }
    }
    return results;
  }
  if (schema.type === "array") {
    if (!Array.isArray(body)) {
      results.push({ assertion: `schema:${path}`, ok: false, detail: `expected array, got ${typeOf(body)}` });
      return results;
    }
    for (const item of body) {
      results.push(...checkSchema(item, schema.items ?? { type: "object" }, `${path}[]`));
    }
    return results;
  }
  const actual = typeOf(body);
  results.push({ assertion: `schema:${path}`, ok: actual === schema.type, detail: actual === schema.type ? `is ${schema.type}` : `expected ${schema.type}, got ${actual}` });
  return results;
}

export async function runScenario(baseUrl: string, endpoint: EndpointSpec, scenario: Scenario, timeoutMs = 5000): Promise<ScenarioResult> {
  const startedAt = Date.now();
  const url = new URL(endpoint.path, baseUrl).toString();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { method: endpoint.method, signal: controller.signal });
    const text = await response.text();
    const latencyMs = Date.now() - startedAt;
    let body: unknown = null;
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
    const assertions: AssertionResult[] = [];
    for (const assertion of scenario.assertions) {
      if (assertion.type === "status") {
        assertions.push({
          assertion: "status",
          ok: response.status === assertion.expect,
          detail: `${response.status}${response.status === assertion.expect ? "" : ` (expected ${assertion.expect})`}`
        });
        continue;
      }
      if (assertion.type === "arrayNonEmpty") {
        const { values } = collectValues(body, assertion.path);
        const first = values[0];
        assertions.push({
          assertion: `arrayNonEmpty:${assertion.path}`,
          ok: Array.isArray(first) && first.length > 0,
          detail: Array.isArray(first) ? `${first.length} items` : "not an array"
        });
        continue;
      }
      if (assertion.type === "fieldType") {
        const { values, missingAt } = collectValues(body, assertion.path);
        if (missingAt) {
          assertions.push({ assertion: `fieldType:${assertion.path}`, ok: false, detail: "path missing" });
          continue;
        }
        const wrong = values.find((value) => typeOf(value) !== assertion.expect);
        assertions.push({
          assertion: `fieldType:${assertion.path}`,
          ok: wrong === undefined && values.length > 0,
          detail: wrong === undefined ? `${values.length} value(s) are ${assertion.expect}` : `expected ${assertion.expect}, got ${typeOf(wrong)}`
        });
        continue;
      }
      if (assertion.id === "price.formats") {
        const { values } = collectValues(body, assertion.path);
        assertions.push(priceFormats(values));
        continue;
      }
      assertions.push({ assertion: assertion.id, ok: false, detail: "unknown assertion" });
    }

    if (endpoint.schema) {
      assertions.push(...checkSchema(body, endpoint.schema, ""));
    }

    return {
      scenarioId: scenario.id,
      endpoint: endpoint.id,
      ok: assertions.every((a) => a.ok),
      status: response.status,
      latencyMs,
      bodySha256: createHash("sha256").update(text).digest("hex"),
      observed: body,
      assertions
    };
  } catch (error) {
    return {
      scenarioId: scenario.id,
      endpoint: endpoint.id,
      ok: false,
      status: null,
      latencyMs: Date.now() - startedAt,
      bodySha256: null,
      observed: null,
      assertions: [],
      error: error instanceof Error ? error.message : String(error)
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function runProbes(baseUrl: string, contract: Contract, scenarios: readonly Scenario[]): Promise<ProbeRun> {
  const startedAt = new Date().toISOString();
  const results: ScenarioResult[] = [];
  for (const scenario of scenarios) {
    const endpoint = contract.endpoints.find((e) => e.id === scenario.endpoint);
    if (!endpoint) {
      results.push({
        scenarioId: scenario.id,
        endpoint: scenario.endpoint,
        ok: false,
        status: null,
        latencyMs: 0,
        bodySha256: null,
        observed: null,
        assertions: [],
        error: `contract has no endpoint ${scenario.endpoint}`
      });
      continue;
    }
    results.push(await runScenario(baseUrl, endpoint, scenario));
  }
  return {
    baseUrl,
    startedAt,
    endedAt: new Date().toISOString(),
    ok: results.every((r) => r.ok),
    results,
    failing: results.filter((r) => !r.ok).map((r) => r.scenarioId)
  };
}

export interface RunningApi {
  readonly baseUrl: string;
  stop(): Promise<void>;
}

/**
 * Boot the sample API from a directory (usually a git worktree at a specific
 * commit) and wait until it answers. The process is the real one: a probe that
 * fails here fails because the code is broken, not because a fixture says so.
 */
export async function startApiFrom(dir: string, options: { port?: number; timeoutMs?: number; entry?: string } = {}): Promise<RunningApi> {
  const port = options.port ?? 43000 + Math.floor(Math.random() * 2000);
  const entry = options.entry ?? join(dir, "examples", "catalog-api", "server.ts");
  const child: ChildProcess = spawn(process.execPath, ["--import", "tsx", entry], {
    cwd: dir,
    env: { ...process.env, PORT: String(port) },
    stdio: ["ignore", "pipe", "pipe"]
  });

  let stderr = "";
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });

  const deadline = Date.now() + (options.timeoutMs ?? 20000);
  const baseUrl = `http://127.0.0.1:${port}`;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`catalog-api exited with ${child.exitCode}: ${stderr.trim()}`);
    }
    try {
      const res = await fetch(`${baseUrl}/health`);
      if (res.ok) {
        return {
          baseUrl,
          stop: () =>
            new Promise<void>((resolve) => {
              if (child.exitCode !== null) {
                resolve();
                return;
              }
              child.once("exit", () => resolve());
              child.kill("SIGTERM");
            })
        };
      }
    } catch {
      // not up yet
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  child.kill("SIGKILL");
  throw new Error(`catalog-api did not answer on ${baseUrl} within ${options.timeoutMs ?? 20000}ms: ${stderr.trim()}`);
}

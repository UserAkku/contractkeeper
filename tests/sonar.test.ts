/**
 * The SonarQube client, against a fake HTTP surface.
 *
 * The branch matters: a test that scans a throwaway worktree must not upload its
 * analysis to the project's default branch, and the gate lookup has to ask for
 * the same branch it scanned.
 */
import { describe, expect, it } from "vitest";
import { SonarClient } from "../src/tools/sonar.js";

function fakeFetch(replies: Record<string, unknown>, seen: string[]): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = String(input);
    seen.push(url);
    const path = new URL(url).pathname;
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify(replies[path] ?? {})
    } as unknown as Response;
  }) as unknown as typeof fetch;
}

describe("sonar client", () => {
  it("asks for the configured branch when looking an analysis up", async () => {
    const seen: string[] = [];
    const client = new SonarClient({
      host: "https://sonarcloud.io",
      token: "t",
      projectKey: "p",
      branch: "crash-test",
      fetchImpl: fakeFetch({ "/api/project_analyses/search": { analyses: [{ key: "a1", revision: "abc" }] } }, seen)
    });
    const found = await client.findAnalysisForCommit("abc");
    expect(found?.key).toBe("a1");
    expect(seen[0]).toContain("branch=crash-test");
  });

  it("asks for the default branch when none is configured", async () => {
    const seen: string[] = [];
    const client = new SonarClient({
      host: "https://sonarcloud.io",
      token: "t",
      projectKey: "p",
      fetchImpl: fakeFetch({ "/api/project_analyses/search": { analyses: [] } }, seen)
    });
    expect(await client.findAnalysisForCommit("abc")).toBeNull();
    expect(seen[0]).not.toContain("branch=");
  });

  it("reads a gate for one analysis", async () => {
    const seen: string[] = [];
    const client = new SonarClient({
      host: "https://sonarcloud.io",
      token: "t",
      projectKey: "p",
      fetchImpl: fakeFetch(
        { "/api/qualitygates/project_status": { projectStatus: { status: "OK", conditions: [] } } },
        seen
      )
    });
    const gate = await client.gateForAnalysis("a1", "abc");
    expect(gate.state).toBe("OK");
    expect(seen[0]).toContain("analysisId=a1");
  });
});

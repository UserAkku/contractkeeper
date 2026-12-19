import { describe, expect, it } from "vitest";
import { SonarClient } from "../src/tools/sonar.js";

function fakeFetchWithStatus(
  replyData: unknown,
  status = 200,
  seen: string[] = []
): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = String(input);
    seen.push(url);
    return {
      ok: status >= 200 && status < 300,
      status,
      text: async () => JSON.stringify(replyData)
    } as unknown as Response;
  }) as unknown as typeof fetch;
}

describe("sonar issuesNewCode", () => {
  it("requests correct parameters including branch when present", async () => {
    const seen: string[] = [];
    const client = new SonarClient({
      host: "https://sonarcloud.io",
      token: "token",
      projectKey: "my-project",
      branch: "feature-branch",
      fetchImpl: fakeFetchWithStatus({ issues: [] }, 200, seen)
    });

    await client.issuesNewCode();
    expect(seen).toHaveLength(1);
    const parsedUrl = new URL(seen[0] ?? "");
    expect(parsedUrl.pathname).toBe("/api/issues/search");
    expect(parsedUrl.searchParams.get("componentKeys")).toBe("my-project");
    expect(parsedUrl.searchParams.get("resolved")).toBe("false");
    expect(parsedUrl.searchParams.get("inNewCodePeriod")).toBe("true");
    expect(parsedUrl.searchParams.get("ps")).toBe("100");
    expect(parsedUrl.searchParams.get("branch")).toBe("feature-branch");
  });

  it("requests without branch when branch is absent", async () => {
    const seen: string[] = [];
    const client = new SonarClient({
      host: "https://sonarcloud.io",
      token: "token",
      projectKey: "my-project",
      fetchImpl: fakeFetchWithStatus({ issues: [] }, 200, seen)
    });

    await client.issuesNewCode();
    expect(seen).toHaveLength(1);
    const parsedUrl = new URL(seen[0] ?? "");
    expect(parsedUrl.searchParams.has("branch")).toBe(false);
  });

  it("strips project prefix from component, handles null lines and defaults missing fields", async () => {
    const client = new SonarClient({
      host: "https://sonarcloud.io",
      token: "token",
      projectKey: "my-project",
      fetchImpl: fakeFetchWithStatus({
        issues: [
          {
            component: "my-project:src/cli.ts",
            line: 42
          }
        ]
      })
    });

    const issues = await client.issuesNewCode();
    expect(issues).toHaveLength(1);
    expect(issues[0]).toEqual({
      rule: "",
      severity: "",
      component: "src/cli.ts",
      line: 42,
      message: ""
    });
  });

  it("handles null line explicitly as null when absent", async () => {
    const client = new SonarClient({
      host: "https://sonarcloud.io",
      token: "token",
      projectKey: "my-project",
      fetchImpl: fakeFetchWithStatus({
        issues: [
          {
            rule: "typescript:S1234",
            severity: "MAJOR",
            component: "my-project:src/main.ts",
            message: "Fix this"
          }
        ]
      })
    });

    const issues = await client.issuesNewCode();
    expect(issues[0]!.line).toBeNull();
  });

  it("returns an empty list on HTTP error (status >= 300)", async () => {
    const client = new SonarClient({
      host: "https://sonarcloud.io",
      token: "token",
      projectKey: "my-project",
      fetchImpl: fakeFetchWithStatus({ issues: [] }, 500)
    });

    const issues = await client.issuesNewCode();
    expect(issues).toEqual([]);
  });

  it("returns an empty list on null body or non-json response", async () => {
    const client = new SonarClient({
      host: "https://sonarcloud.io",
      token: "token",
      projectKey: "my-project",
      fetchImpl: (async () => ({
        ok: true,
        status: 200,
        text: async () => ""
      })) as unknown as typeof fetch
    });

    const issues = await client.issuesNewCode();
    expect(issues).toEqual([]);
  });

  it("sorts result by component, then line with null last, then rule", async () => {
    const client = new SonarClient({
      host: "https://sonarcloud.io",
      token: "token",
      projectKey: "p",
      fetchImpl: fakeFetchWithStatus({
        issues: [
          { component: "p:b.ts", line: 10, rule: "r2" },
          { component: "p:a.ts", line: 5, rule: "r1" },
          { component: "p:a.ts", line: null, rule: "r1" },
          { component: "p:a.ts", line: 5, rule: "r0" },
          { component: "p:a.ts", line: 2, rule: "r3" }
        ]
      })
    });

    const issues = await client.issuesNewCode();
    expect(issues.map((i) => `${i.component}:${i.line}:${i.rule}`)).toEqual([
      "a.ts:2:r3",
      "a.ts:5:r0",
      "a.ts:5:r1",
      "a.ts:null:r1",
      "b.ts:10:r2"
    ]);
  });

  it("caps at 100 findings when API returns more", async () => {
    const manyIssues = Array.from({ length: 150 }, (_, i) => ({
      component: `p:file${i}.ts`,
      line: 1,
      rule: `rule${i}`
    }));
    const client = new SonarClient({
      host: "https://sonarcloud.io",
      token: "token",
      projectKey: "p",
      fetchImpl: fakeFetchWithStatus({ issues: manyIssues })
    });

    const issues = await client.issuesNewCode();
    expect(issues).toHaveLength(100);
  });
});

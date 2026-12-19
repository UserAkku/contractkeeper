/**
 * A local GitHub API double.
 *
 * Used by the crash test and by the unit tests so that the exact window between
 * "GitHub created the PR" and "we saved the number" can be reproduced on
 * demand, deterministically, without touching a real repository.
 *
 * This is a test double and is labelled as one everywhere it appears.
 */
import { createServer, type Server } from "node:http";

export interface StubPullRequest {
  number: number;
  html_url: string;
  state: string;
  created_at: string;
  head: { sha: string; ref: string };
  base: { ref: string };
  title: string;
  body: string;
}

export interface StubGithub {
  readonly url: string;
  readonly pulls: StubPullRequest[];
  readonly comments: { issue: number; body: string }[];
  close(): Promise<void>;
}

export async function startStubGithub(
  options: { owner?: string; repo?: string; headSha?: string } = {}
): Promise<StubGithub> {
  const owner = options.owner ?? "UserAkku";
  const repo = options.repo ?? "contractkeeper";
  const pulls: StubPullRequest[] = [];
  const comments: { issue: number; body: string }[] = [];

  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const send = (status: number, body: unknown): void => {
      const payload = JSON.stringify(body);
      res.writeHead(status, { "content-type": "application/json" });
      res.end(payload);
    };

    if (req.method === "GET" && url.pathname === `/repos/${owner}/${repo}/pulls`) {
      const head = url.searchParams.get("head") ?? "";
      const branch = head.includes(":") ? head.split(":")[1] : head;
      send(200, pulls.filter((pr) => pr.head.ref === branch));
      return;
    }

    if (req.method === "POST" && url.pathname === `/repos/${owner}/${repo}/pulls`) {
      let raw = "";
      req.on("data", (chunk: Buffer) => {
        raw += chunk.toString();
      });
      req.on("end", () => {
        const body = JSON.parse(raw || "{}") as { title?: string; body?: string; head?: string; base?: string };
        const existing = pulls.find((pr) => pr.head.ref === body.head);
        if (existing) {
          // GitHub answers 422 when a PR already exists for the head branch.
          send(422, { message: "A pull request already exists for this head." });
          return;
        }
        const number = pulls.length + 1;
        const pr: StubPullRequest = {
          number,
          html_url: `https://github.com/${owner}/${repo}/pull/${number}`,
          state: "open",
          created_at: new Date().toISOString(),
          // The sha GitHub reports for a pull request is the sha of the branch
          // head at that moment. A test that cares about the exact-commit
          // guarantee sets it; otherwise it is derived from the branch name.
          head: { sha: options.headSha ?? `sha-${body.head}`, ref: body.head ?? "" },
          base: { ref: body.base ?? "main" },
          title: body.title ?? "",
          body: body.body ?? ""
        };
        pulls.push(pr);
        send(201, pr);
      });
      return;
    }

    const prMatch = /^\/repos\/[^/]+\/[^/]+\/pulls\/(\d+)$/.exec(url.pathname);
    if (req.method === "GET" && prMatch) {
      const pr = pulls.find((item) => item.number === Number(prMatch[1]));
      if (!pr) {
        send(404, { message: "Not Found" });
        return;
      }
      send(200, pr);
      return;
    }

    const commentMatch = /^\/repos\/[^/]+\/[^/]+\/issues\/(\d+)\/comments$/.exec(url.pathname);
    if (req.method === "POST" && commentMatch) {
      let raw = "";
      req.on("data", (chunk: Buffer) => {
        raw += chunk.toString();
      });
      req.on("end", () => {
        const body = JSON.parse(raw || "{}") as { body?: string };
        comments.push({ issue: Number(commentMatch[1]), body: body.body ?? "" });
        send(201, { id: comments.length });
      });
      return;
    }

    send(404, { message: `no stub route for ${req.method} ${url.pathname}` });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;

  return {
    url: `http://127.0.0.1:${port}`,
    pulls,
    comments,
    close: () => new Promise<void>((resolve) => server.close(() => resolve()))
  };
}

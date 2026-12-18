/**
 * The smallest GitHub client that can publish one repair and prove it exists.
 *
 * The important method is findPullRequestByHead: it is how a restart discovers
 * that the PR it was about to open already exists.
 */
export interface GithubOptions {
  readonly token: string;
  readonly repository: string;
  readonly apiBase?: string;
  readonly fetchImpl?: typeof fetch;
}

export interface PullRequest {
  readonly number: number;
  readonly htmlUrl: string;
  readonly state: string;
  readonly headSha: string;
  readonly headRef: string;
  readonly createdAt: string;
}

interface RawPullRequest {
  number: number;
  html_url: string;
  state: string;
  created_at: string;
  head: { sha: string; ref: string };
}

export class GithubClient {
  private readonly token: string;
  readonly repository: string;
  private readonly apiBase: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: GithubOptions) {
    this.token = options.token;
    this.repository = options.repository;
    this.apiBase = options.apiBase ?? "https://api.github.com";
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  get owner(): string {
    return this.repository.split("/")[0] ?? "";
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<{ status: number; data: T | null; text: string }> {
    const response = await this.fetchImpl(`${this.apiBase}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${this.token}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "content-type": "application/json",
        "user-agent": "contractkeeper"
      },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    const text = await response.text();
    let data: T | null = null;
    if (text !== "") {
      try {
        data = JSON.parse(text) as T;
      } catch {
        data = null;
      }
    }
    return { status: response.status, data, text };
  }

  async getBranchSha(branch: string): Promise<string | null> {
    const { status, data } = await this.request<{ object: { sha: string } }>("GET", `/repos/${this.repository}/git/ref/heads/${branch}`);
    if (status === 404 || !data) return null;
    if (status >= 300) throw new Error(`github: reading branch ${branch} failed with ${status}`);
    return data.object.sha;
  }

  async createBranch(branch: string, sha: string): Promise<void> {
    const { status, text } = await this.request("POST", `/repos/${this.repository}/git/refs`, {
      ref: `refs/heads/${branch}`,
      sha
    });
    if (status === 422) return;
    if (status >= 300) throw new Error(`github: creating branch ${branch} failed with ${status}: ${text}`);
  }

  async findPullRequestByHead(branch: string): Promise<PullRequest | null> {
    const head = `${this.owner}:${branch}`;
    const { status, data, text } = await this.request<RawPullRequest[]>(
      "GET",
      `/repos/${this.repository}/pulls?head=${encodeURIComponent(head)}&state=all&per_page=10`
    );
    if (status >= 300) throw new Error(`github: listing pull requests for ${head} failed with ${status}: ${text}`);
    const first = data?.[0];
    if (!first) return null;
    return {
      number: first.number,
      htmlUrl: first.html_url,
      state: first.state,
      headSha: first.head.sha,
      headRef: first.head.ref,
      createdAt: first.created_at
    };
  }

  async createPullRequest(input: { title: string; body: string; head: string; base: string }): Promise<PullRequest> {
    const { status, data, text } = await this.request<RawPullRequest>("POST", `/repos/${this.repository}/pulls`, {
      title: input.title,
      body: input.body,
      head: input.head,
      base: input.base
    });
    if (status >= 300 || !data) {
      throw new Error(`github: creating the pull request failed with ${status}: ${text}`);
    }
    return {
      number: data.number,
      htmlUrl: data.html_url,
      state: data.state,
      headSha: data.head.sha,
      headRef: data.head.ref,
      createdAt: data.created_at
    };
  }

  async getPullRequest(number: number): Promise<PullRequest | null> {
    const { status, data } = await this.request<RawPullRequest>("GET", `/repos/${this.repository}/pulls/${number}`);
    if (status === 404 || !data) return null;
    return {
      number: data.number,
      htmlUrl: data.html_url,
      state: data.state,
      headSha: data.head.sha,
      headRef: data.head.ref,
      createdAt: data.created_at
    };
  }

  async commentOnPullRequest(number: number, body: string): Promise<void> {
    const { status, text } = await this.request("POST", `/repos/${this.repository}/issues/${number}/comments`, { body });
    if (status >= 300) throw new Error(`github: commenting on #${number} failed with ${status}: ${text}`);
  }
}

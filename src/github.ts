import { Refused, requestJson } from "./http.ts";

export interface Pull {
  number: number;
  url: string;
  state: "open" | "closed";
  merged: boolean;
  sha: string;
}

interface RawPull {
  number: number;
  html_url: string;
  state: "open" | "closed";
  merged_at: string | null;
  head: { sha: string };
}

function toPull(raw: RawPull): Pull {
  return { number: raw.number, url: raw.html_url, state: raw.state, merged: raw.merged_at !== null, sha: raw.head.sha };
}

/**
 * The few GitHub calls Keeper needs. Each change first looks at what is already there, so a crew that crashed
 * halfway can repeat the call without repeating the change.
 */
export class GitHub {
  readonly #base: string;
  readonly #owner: string;
  readonly #token: string;

  constructor(url: string, repo: string, token: string) {
    this.#base = `${url}/repos/${repo}`;
    this.#owner = repo.split("/")[0] ?? "";
    this.#token = token;
  }

  #call<T>(method: string, path: string, body?: unknown): Promise<T> {
    return requestJson<T>(`${this.#base}${path}`, {
      method,
      body,
      tries: method === "GET" ? 3 : 1,
      headers: { authorization: `Bearer ${this.#token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" },
    });
  }

  async findPull(branch: string): Promise<Pull | undefined> {
    const pulls = await this.#call<RawPull[]>("GET", `/pulls?state=all&head=${encodeURIComponent(`${this.#owner}:${branch}`)}`);
    return pulls[0] ? toPull(pulls[0]) : undefined;
  }

  async pull(number: number): Promise<Pull> {
    return toPull(await this.#call<RawPull>("GET", `/pulls/${number}`));
  }

  async openPull(branch: string, title: string, body: string): Promise<{ pull: Pull; reused: boolean }> {
    const existing = await this.findPull(branch);
    if (existing) return { pull: existing, reused: true };
    return { pull: toPull(await this.#call<RawPull>("POST", "/pulls", { title, body, head: branch, base: "main" })), reused: false };
  }

  /** Merges only if the pull request still points at the commit that passed the checks. */
  async merge(number: number, sha: string, title: string): Promise<{ merged: boolean; already: boolean; reason?: string }> {
    const before = await this.pull(number);
    if (before.merged) return { merged: true, already: true };
    if (before.state === "closed") return { merged: false, already: false, reason: "the pull request was closed by someone else" };
    if (before.sha !== sha) return { merged: false, already: false, reason: "the pull request has commits the crew did not check" };
    try {
      await this.#call("PUT", `/pulls/${number}/merge`, { sha, merge_method: "squash", commit_title: `${title} (#${number})`, commit_message: "" });
      return { merged: true, already: false };
    } catch (error) {
      if (error instanceof Refused) return { merged: false, already: false, reason: error.message };
      throw error;
    }
  }

  async closePull(number: number, reason: string): Promise<void> {
    const pull = await this.pull(number);
    if (pull.state === "closed") return;
    await this.#call("POST", `/issues/${number}/comments`, { body: reason });
    await this.#call("PATCH", `/pulls/${number}`, { state: "closed" });
  }
}

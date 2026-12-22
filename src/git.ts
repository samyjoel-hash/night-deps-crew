import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { runCommand } from "./command.ts";
import { RetryLater } from "./http.ts";
import { withoutSecrets } from "./settings.ts";

export const APP = "demo-app";

/** Git in working copies of the crew's own, under .night/. The checkout a person works in is never touched. */
export class Git {
  readonly #root: string;
  readonly #copies: string;
  readonly #env: NodeJS.ProcessEnv;

  constructor(root: string, githubToken: string) {
    this.#root = root;
    this.#copies = join(root, ".night", "copies");
    // The token travels in the environment, so it never shows up in a command line or a git config file.
    const basic = Buffer.from(`x-access-token:${githubToken}`).toString("base64");
    this.#env = {
      ...withoutSecrets(),
      GIT_TERMINAL_PROMPT: "0",
      GIT_CONFIG_COUNT: "2",
      GIT_CONFIG_KEY_0: "credential.helper",
      GIT_CONFIG_VALUE_0: "",
      GIT_CONFIG_KEY_1: "http.https://github.com/.extraheader",
      GIT_CONFIG_VALUE_1: `Authorization: Basic ${basic}`,
    };
  }

  async #git(cwd: string, args: readonly string[], network = false): Promise<string> {
    const result = await runCommand("/usr/bin/git", args, { cwd, timeoutMs: 120_000, env: this.#env });
    if (result.code === 0) return result.stdout.trim();
    const message = `git ${args[0]} failed: ${result.stderr.trim().slice(0, 300) || "time limit reached"}`;
    throw network ? new RetryLater(message) : new Error(message);
  }

  copyOf(name: string): string {
    return join(this.#copies, name);
  }

  /** A read-only look at main as it is on GitHub now. */
  async freshMain(): Promise<string> {
    const copy = this.copyOf("main");
    await this.#git(this.#root, ["fetch", "--quiet", "origin", "main"], true);
    await this.#git(this.#root, ["worktree", "prune"]);
    if (existsSync(copy)) await this.#git(copy, ["checkout", "--quiet", "--detach", "--force", "origin/main"]);
    else await this.#git(this.#root, ["worktree", "add", "--quiet", "--detach", copy, "origin/main"]);
    return copy;
  }

  /** A clean working copy on a new branch from main. Work left there by a crash is thrown away and done again. */
  async startBranch(name: string, branch: string): Promise<{ copy: string; base: string }> {
    const copy = this.copyOf(name);
    await this.#git(this.#root, ["fetch", "--quiet", "origin", "main"], true);
    await this.removeCopy(name);
    await this.#git(this.#root, ["worktree", "add", "--quiet", "--no-track", "-B", branch, copy, "origin/main"]);
    return { copy, base: await this.head(copy) };
  }

  async removeCopy(name: string): Promise<void> {
    rmSync(this.copyOf(name), { recursive: true, force: true });
    await this.#git(this.#root, ["worktree", "prune"]);
  }

  head(copy: string): Promise<string> {
    return this.#git(copy, ["rev-parse", "HEAD"]);
  }

  /** Back to the last commit, with everything made since then gone. Ignored files such as node_modules stay. */
  async discardChanges(copy: string): Promise<void> {
    await this.#git(copy, ["reset", "--quiet", "--hard", "HEAD"]);
    await this.#git(copy, ["clean", "--quiet", "-fd"]);
  }

  /** Files that differ from a commit, new ones included. */
  async changedFiles(copy: string, since: string): Promise<string[]> {
    const tracked = await this.#git(copy, ["diff", "--name-only", "--no-renames", since]);
    const untracked = await this.#git(copy, ["ls-files", "--others", "--exclude-standard"]);
    return [...new Set(`${tracked}\n${untracked}`.split("\n").filter(Boolean))].sort((a, b) => a.localeCompare(b));
  }

  fileAt(copy: string, commit: string, path: string): Promise<string> {
    return this.#git(copy, ["show", `${commit}:${path}`]);
  }

  /** The commit main points at on GitHub now. */
  async mainHead(): Promise<string> {
    await this.#git(this.#root, ["fetch", "--quiet", "origin", "main"], true);
    return this.#git(this.#root, ["rev-parse", "origin/main"]);
  }

  async commit(copy: string, message: string): Promise<string> {
    await this.#git(copy, ["add", "--all", "--", APP]);
    if (await this.#git(copy, ["diff", "--cached", "--name-only"])) await this.#git(copy, ["commit", "--quiet", "-m", message]);
    return this.head(copy);
  }

  async push(copy: string, branch: string): Promise<void> {
    await this.#git(copy, ["push", "--quiet", "origin", `HEAD:refs/heads/${branch}`], true);
  }

  async deleteRemoteBranch(branch: string): Promise<void> {
    const found = await this.#git(this.#root, ["ls-remote", "--heads", "origin", branch], true);
    if (found) await this.#git(this.#root, ["push", "--quiet", "origin", "--delete", branch], true);
  }
}

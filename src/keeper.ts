import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { runCommand } from "./command.ts";
import { type Crew, patiently } from "./crew-context.ts";
import { APP, Git } from "./git.ts";
import { GitHub } from "./github.ts";
import { RetryLater } from "./http.ts";
import { type Manifest, manifestProblem, outOfBounds, strangeSources } from "./inspect.ts";
import type { Data } from "./log.ts";
import { withoutSecrets } from "./settings.ts";
import { type Gate, Sonar } from "./sonar.ts";
import { type Task, titleOf } from "./tasks.ts";
import { firstPrompt, repairPrompt } from "./tirion/prompts.ts";
import { runTirion } from "./tirion/runner.ts";
import { readTests } from "./tirion/stream.ts";

/** How far a task has come. It is saved after every step, so it holds only plain data. */
export interface Work {
  verdict: "go" | "failed" | "later";
  reason: string;
  branch: string;
  base: string;
  sha: string;
  pull: number;
  url: string;
}

const NETWORK_TROUBLE = /ENOTFOUND|ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|network timeout|503 Service|429 Too Many/i;

/** Keeper: has Tirion make every change, and lets a change into main only when the tests and the quality gate pass. */
export class Keeper {
  readonly #crew: Crew;
  readonly git: Git;
  readonly github: GitHub;
  readonly sonar: Sonar;

  constructor(crew: Crew) {
    const { settings } = crew;
    this.#crew = crew;
    this.git = new Git(settings.root, settings.githubToken);
    this.github = new GitHub(settings.urls.github, settings.repo, settings.githubToken);
    this.sonar = new Sonar(settings.urls.sonar, settings.sonarToken, settings.sonarProject);
  }

  #say(task: Task, kind: string, data: Data = {}): void {
    this.#crew.write("keeper", kind, data, task.id);
  }

  branchOf(task: Task): string {
    return `${this.#crew.dir.split("/").at(-1)}/${task.id}`;
  }

  /** Step 1: Tirion makes the change in a fresh working copy, until Keeper's own checks pass. Repeatable from the start. */
  async change(task: Task): Promise<Work> {
    const branch = this.branchOf(task);
    const { copy, base } = await patiently(this.#crew, "keeper", task.id, () => this.git.startBranch(task.id, branch));
    const work: Work = { verdict: "go", reason: "", branch, base, sha: base, pull: 0, url: "" };
    this.#say(task, "branch.started", { branch, base });
    const problem = await patiently(this.#crew, "keeper", task.id, () => this.#install(copy));
    if (problem) return { ...work, verdict: "failed", reason: `main does not install: ${problem}` };
    return this.#untilChecksPass(task, work, firstPrompt(task), this.#crew.settings.repairs + 1);
  }

  /** Step 2: the branch goes to GitHub as a pull request. Finds its own pull request again after a crash. */
  async propose(task: Task, work: Work): Promise<Work> {
    if (work.verdict !== "go") return work;
    const copy = this.git.copyOf(task.id);
    await patiently(this.#crew, "keeper", task.id, () => this.git.push(copy, work.branch));
    const { pull, reused } = await patiently(this.#crew, "keeper", task.id, () =>
      this.github.openPull(work.branch, titleOf(task), this.#describe(task)),
    );
    this.#say(task, "pull.opened", { number: pull.number, url: pull.url, reused });
    return { ...work, pull: pull.number, url: pull.url };
  }

  /** Step 3: waits for SonarQube's verdict on exactly this commit. A failed gate goes back to Tirion. */
  async judge(task: Task, work: Work): Promise<Work> {
    if (work.verdict !== "go") return work;
    const copy = this.git.copyOf(task.id);
    await this.git.discardChanges(copy);
    let now = { ...work, sha: await this.git.head(copy) };
    for (let repairsLeft = this.#crew.settings.repairs; ; repairsLeft -= 1) {
      await patiently(this.#crew, "keeper", task.id, () => this.git.push(copy, work.branch));
      const gate = await this.#gateFor(task, now);
      this.#say(task, "gate.read", { status: gate.status, failed: gate.failed, sha: now.sha });
      if (gate.status === "OK") return now;
      if (gate.status !== "ERROR") return { ...now, verdict: "failed", reason: "SonarQube gave no quality gate result for this commit in time" };
      const reason = `the SonarQube quality gate failed: ${gate.failed.join("; ") || "no details given"}`;
      if (repairsLeft <= 0) return { ...now, verdict: "failed", reason };
      now = await this.#untilChecksPass(task, now, repairPrompt(task, `The tests pass, but ${reason}.`), 1);
      if (now.verdict !== "go") return now;
    }
  }

  /** Step 4: merges, or closes the pull request and says why. Both look first, so neither can happen twice. */
  async settle(task: Task, given: Work): Promise<Work> {
    let work = given;
    if (work.verdict === "go") work = await this.#merge(task, work);
    if (work.verdict !== "go" && work.pull > 0) {
      const { pull, reason } = work;
      const words = work.verdict === "later" ? `Left for another night: ${reason}.` : `Not merged: ${reason}.`;
      await patiently(this.#crew, "keeper", task.id, () => this.github.closePull(pull, words));
      this.#say(task, "pull.closed", { number: pull, url: work.url, reason });
    }
    await patiently(this.#crew, "keeper", task.id, () => this.git.deleteRemoteBranch(work.branch));
    await this.git.removeCopy(task.id);
    return work;
  }

  /** Ends a task that keeps breaking the crew itself. If it was merged after all, it counts as merged. */
  async abandon(task: Task, reason: string): Promise<Work> {
    const branch = this.branchOf(task);
    const pull = await patiently(this.#crew, "keeper", task.id, () => this.github.findPull(branch));
    const work: Work = { verdict: "failed", reason, branch, base: "", sha: pull?.sha ?? "", pull: pull?.number ?? 0, url: pull?.url ?? "" };
    if (pull?.merged) {
      this.#say(task, "task.merged", { number: pull.number, url: pull.url, already: true });
      return { ...work, verdict: "go", reason: "" };
    }
    return this.settle(task, work);
  }

  async #merge(task: Task, work: Work): Promise<Work> {
    const { pull, sha } = work;
    const before = await patiently(this.#crew, "keeper", task.id, () => this.github.pull(pull));
    const main = await patiently(this.#crew, "keeper", task.id, () => this.git.mainHead());
    if (!before.merged && main !== work.base) {
      return { ...work, verdict: "later", reason: "main changed while the crew worked, so the checks no longer cover the result" };
    }
    const result = await patiently(this.#crew, "keeper", task.id, () => this.github.merge(pull, sha, titleOf(task)));
    if (!result.merged) return { ...work, verdict: "failed", reason: `GitHub did not merge it: ${result.reason ?? "no reason given"}` };
    this.#say(task, "task.merged", { number: pull, url: work.url, already: result.already });
    return work;
  }

  async #gateFor(task: Task, work: Work): Promise<Gate> {
    const { gateTimeoutMs, pollMs } = this.#crew.settings;
    const deadline = Date.now() + gateTimeoutMs;
    this.#say(task, "gate.waiting", { sha: work.sha });
    for (;;) {
      const gate = await patiently(this.#crew, "keeper", task.id, () => this.sonar.pullGate(work.pull, work.sha));
      if (gate.status === "OK" || gate.status === "ERROR" || Date.now() > deadline) return gate;
      await sleep(pollMs);
    }
  }

  async #untilChecksPass(task: Task, work: Work, prompt: string, tries: number): Promise<Work> {
    const copy = this.git.copyOf(task.id);
    let next = prompt;
    let reason = "";
    for (let attempt = 1; attempt <= tries; attempt += 1) {
      const note = await this.#askTirion(task, copy, next);
      const problem = await patiently(this.#crew, "keeper", task.id, () => this.#inspect(task, copy, work));
      if (!problem) return { ...work, sha: await this.git.commit(copy, titleOf(task)) };
      reason = problem;
      this.#say(task, "change.rejected", { attempt, reason });
      next = repairPrompt(task, `${note}${problem}`);
    }
    return { ...work, verdict: "failed", reason: reason.split("\n")[0] ?? reason };
  }

  /** One Tirion run that counts. A used-up quota or a busy service is waited out and costs the task nothing. */
  async #askTirion(task: Task, copy: string, prompt: string): Promise<string> {
    const { settings, dir, write, events } = this.#crew;
    return patiently(this.#crew, "tirion", task.id, async () => {
      const attempt = events().filter((event) => event.kind === "tirion.started" && event.task === task.id).length + 1;
      const recording = join(dir, "tirion", `${task.id}-${attempt}.jsonl`);
      const install = task.type === "update" ? { name: task.name, version: task.to } : undefined;
      const result = await runTirion(settings, { copy, task: task.id, attempt, prompt, recording, timeoutMs: settings.tirion.timeoutMs, ...(install ? { install } : {}) }, write);
      if (result.ending === "quota") throw new RetryLater(`Tirion's quota is used up: ${result.message}`, result.resetAt ?? new Date(Date.now() + settings.pauseMs * 30));
      if (result.ending === "offline") throw new RetryLater(`Tirion could not reach its model: ${result.message}`);
      if (result.ending === "timeout") return "The last try ran out of time. ";
      if (result.ending === "refused") return "The last try was stopped because it asked for a permission nobody can give at night. ";
      return "";
    });
  }

  async #install(copy: string): Promise<string | undefined> {
    const result = await runCommand("npm", ["ci", "--ignore-scripts", "--no-fund", "--no-audit"], {
      cwd: join(copy, APP),
      timeoutMs: 5 * 60_000,
      env: withoutSecrets(),
    });
    if (result.code === 0) return undefined;
    const output = `${result.stderr}\n${result.stdout}`.trim();
    if (result.timedOut || NETWORK_TROUBLE.test(output)) throw new RetryLater(`npm ci could not reach the registry: ${output.slice(0, 200)}`);
    return `npm ci failed:\n${output.slice(-2_000)}`;
  }

  /** Keeper's own look at a change: the right files, the right dependency, a clean install and green checks. */
  async #inspect(task: Task, copy: string, work: Work): Promise<string | undefined> {
    const files = await this.git.changedFiles(copy, work.base);
    const strangers = outOfBounds(files);
    if (strangers.length > 0) {
      await this.git.discardChanges(copy);
      return `The last try changed files it must not touch (${strangers.slice(0, 5).join(", ")}), so its changes were thrown away. Start again.`;
    }
    if (files.length === 0) return "Nothing was changed.";
    const manifestFile = `${APP}/package.json`;
    const before = JSON.parse(await this.git.fileAt(copy, work.base, manifestFile)) as Manifest;
    const after = JSON.parse(readFileSync(join(copy, manifestFile), "utf8")) as Manifest;
    const wrong = manifestProblem(task, before, after);
    if (wrong) return wrong;
    const sources = strangeSources(readFileSync(join(copy, APP, "package-lock.json"), "utf8"));
    if (sources.length > 0) return `The lockfile takes packages from outside the npm registry: ${sources.slice(0, 5).join(", ")}.`;
    const broken = await this.#install(copy);
    if (broken) return broken;

    const check = await runCommand("npm", ["run", "check"], { cwd: join(copy, APP), timeoutMs: 5 * 60_000, env: withoutSecrets() });
    const tests = readTests(check.stdout);
    const failed = tests.filter((line) => !line.ok).length;
    const ok = check.code === 0 && failed === 0 && tests.length > 0;
    this.#say(task, "check.finished", { ok, passed: tests.length - failed, failed, files, tests: tests.map((line) => ({ ...line })) });
    if (ok) return undefined;
    const why = check.timedOut ? "npm run check ran out of time" : `npm run check fails (${failed} failing tests)`;
    return `${why}.\n${`${check.stdout}\n${check.stderr}`.trim().slice(-4_000)}`;
  }

  #describe(task: Task): string {
    const what =
      task.type === "sonar"
        ? `Fixes SonarQube issue \`${task.rule}\` in \`${task.file}\` line ${task.line}: ${task.message}`
        : [`Moves \`${task.name}\` from ${task.from} to ${task.to}.`, ...task.fixes.map((fix) => `- Fixes ${fix.id}: ${fix.summary}`)].join("\n");
    return `${what}\n\nThe change was made by Tirion and checked by Keeper, the night crew's second agent. It is merged only if the tests and the SonarQube quality gate pass for its exact commit.`;
  }
}

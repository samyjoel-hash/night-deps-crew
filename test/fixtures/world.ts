// A small world for the crew: a real git remote, and local stand-ins for GitHub, SonarQube, OSV, npm and the mechanic.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { text } from "node:stream/consumers";
import type { TestContext } from "node:test";
import { type LogEvent, readLog } from "../../src/log.ts";
import { readSettings, type Settings } from "../../src/settings.ts";

const VERSIONS: Record<string, string[]> = { alpha: ["1.0.0", "1.2.0"], beta: ["1.0.0", "2.0.0"] };

const FAKE_NPM = `
const fs = require("node:fs");
const manifest = JSON.parse(fs.readFileSync("package.json", "utf8"));
const newest = { alpha: "1.2.0", beta: "2.0.0" };
const [verb] = process.argv.slice(2);
if (verb === "outdated") {
  const old = Object.keys(newest).filter((name) => manifest.dependencies[name] !== newest[name]);
  console.log(JSON.stringify(Object.fromEntries(old.map((name) => [name, { latest: newest[name] }]))));
  process.exitCode = old.length ? 1 : 0;
}
if (verb === "run") {
  // Beta 2 breaks the app until the code asks for it.
  const ok = manifest.dependencies.beta === "1.0.0" || fs.readFileSync("src/app.js", "utf8").includes("beta two");
  console.log("✔ uses alpha (1ms)\\n" + (ok ? "✔" : "✖") + " uses beta (1ms)");
  process.exitCode = ok ? 0 : 1;
}
`;

const FAKE_MECHANIC = `
const fs = require("node:fs");
const path = require("node:path");
const prompt = process.argv[process.argv.indexOf("-p") + 1];
const say = (line) => console.log(JSON.stringify(line));
process.chdir("..");
const plan = JSON.parse(fs.readFileSync(path.join(__dirname, "mechanic-plan.json"), "utf8"));
const leaked = ["ANTHROPIC_API_KEY", "GITHUB_TOKEN", "SONAR_TOKEN"].filter((name) => process.env[name]);
if (leaked.length) throw new Error("secrets reached the mechanic: " + leaked);
setTimeout(() => {
  const [, name, version] = /npm install (\\w+)@([\\d.]+)/.exec(prompt);
  const manifest = JSON.parse(fs.readFileSync("demo-app/package.json", "utf8"));
  manifest.dependencies[name] = version;
  fs.writeFileSync("demo-app/package.json", JSON.stringify(manifest, null, 2) + "\\n");
  if (plan.touchesTests) fs.appendFileSync("demo-app/test/app.test.js", "// easier now\\n");
  if (name === "beta" && plan.repairs && prompt.includes("not finished")) fs.appendFileSync("demo-app/src/app.js", "// beta two\\n");
  say({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "1", content: "done" }] } });
  say({ type: "result", subtype: "success", is_error: false, total_cost_usd: 0.01 });
}, plan.ms);
`;

export interface FakePull {
  number: number;
  branch: string;
  title: string;
  state: "open" | "closed";
  merged_at: string | null;
}

export interface WorldOptions {
  /** SonarQube's answer for every pull request. */
  gate?: "OK" | "ERROR" | "NONE";
  mechanic?: { ms?: number; repairs?: boolean; touchesTests?: boolean };
  settings?: Partial<Settings>;
  /** Called when a request has had its effect, but before the crew hears back. */
  afterEffect?: (what: "opened" | "merged", pull: FakePull) => void | Promise<void>;
}

export async function makeWorld(t: TestContext, options: WorldOptions = {}) {
  const home = mkdtempSync(join(tmpdir(), "night-world-"));
  t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 5 }));
  const remote = join(home, "remote.git");
  const root = join(home, "repo");
  const bin = join(home, "bin");
  const git = (cwd: string, ...args: string[]) => {
    const result = spawnSync("/usr/bin/git", args, { cwd, encoding: "utf8" });
    if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
    return result.stdout.trim();
  };
  git(home, "init", "-q", "--bare", "-b", "main", remote);
  git(home, "clone", "-q", remote, root);
  git(root, "config", "user.name", "Test");
  git(root, "config", "user.email", "test@example.com");
  git(root, "checkout", "-q", "-B", "main");
  const files = {
    ".gitignore": "runs/\n.night/\n",
    "demo-app/package.json": `${JSON.stringify({ name: "app", scripts: { check: "true" }, dependencies: { alpha: "1.0.0", beta: "1.0.0" } }, null, 2)}\n`,
    "demo-app/package-lock.json": '{ "packages": {} }\n',
    "demo-app/src/app.js": "// beta one\n",
    "demo-app/test/app.test.js": "// strict\n",
  };
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(join(root, file, ".."), { recursive: true });
    writeFileSync(join(root, file), content);
  }
  git(root, "add", "-A");
  git(root, "commit", "-qm", "start");
  git(root, "push", "-q", "origin", "main");

  mkdirSync(bin);
  const fakeSay = 'require("node:fs").writeFileSync(process.argv[process.argv.indexOf("-o") + 1], process.argv.at(-1));';
  const fakeInfo = 'console.log("estimated duration: 19.5 sec");';
  for (const [name, script] of [["npm", FAKE_NPM], ["claude", FAKE_MECHANIC], ["say", fakeSay], ["afinfo", fakeInfo]] as const) {
    writeFileSync(join(bin, name), `#!${process.execPath}\n${script}`);
    chmodSync(join(bin, name), 0o755);
  }
  writeFileSync(join(bin, "mechanic-plan.json"), JSON.stringify({ ms: 20, repairs: true, ...options.mechanic }));

  const pulls: FakePull[] = [];
  const calls: string[] = [];
  const shaOf = (pull: FakePull) => spawnSync("/usr/bin/git", ["rev-parse", "--verify", "-q", `refs/heads/${pull.branch}`], { cwd: remote, encoding: "utf8" }).stdout.trim();
  const heads = new Map<number, string>();
  const raw = (pull: FakePull) => {
    const sha = shaOf(pull) || heads.get(pull.number) || "";
    heads.set(pull.number, sha);
    return { ...pull, html_url: `https://example.com/pull/${pull.number}`, head: { sha } };
  };

  const answer = async (method: string, url: URL, body: Record<string, string>): Promise<[number, unknown]> => {
    const { pathname: path, searchParams: query } = url;
    if (path === "/v1/query") {
      const { package: pkg, version } = body as unknown as { package: { name: string }; version: string };
      return [200, version === "1.0.0" ? { vulns: [{ id: `GHSA-${pkg.name}`, summary: `a hole in ${pkg.name}` }] } : {}];
    }
    const versions = VERSIONS[path.slice(1)];
    if (versions) return [200, { versions: Object.fromEntries(versions.map((version) => [version, {}])), "dist-tags": { latest: versions.at(-1) } }];
    if (path === "/api/issues/search") return [200, { issues: [] }];
    if (path === "/api/project_pull_requests/list") return [200, { pullRequests: pulls.map((pull) => ({ key: String(pull.number), commit: { sha: shaOf(pull) } })) }];
    if (path === "/api/qualitygates/project_status") {
      const status = query.has("pullRequest") ? (options.gate ?? "OK") : "OK";
      const conditions = status === "ERROR" ? [{ status, metricKey: "new_security_rating", actualValue: "3", errorThreshold: "1" }] : [];
      return [200, { projectStatus: { status, conditions } }];
    }
    if (path === "/repos/me/repo/pulls" && method === "GET") return [200, pulls.filter((pull) => `me:${pull.branch}` === query.get("head")).map(raw)];
    if (path === "/repos/me/repo/pulls") {
      const pull: FakePull = { number: pulls.length + 1, branch: body.head ?? "", title: body.title ?? "", state: "open", merged_at: null };
      pulls.push(pull);
      await options.afterEffect?.("opened", pull);
      return [201, raw(pull)];
    }
    const [, number, merge] = /^\/repos\/me\/repo\/(?:pulls|issues)\/(\d+)(\/\w+)?$/.exec(path) ?? [];
    const pull = pulls[Number(number) - 1];
    if (!pull) return [404, {}];
    if (merge === "/merge") {
      if (pull.state === "closed" || body.sha !== raw(pull).head.sha) return [409, {}];
      git(remote, "update-ref", "refs/heads/main", raw(pull).head.sha);
      Object.assign(pull, { state: "closed", merged_at: new Date().toISOString() });
      await options.afterEffect?.("merged", pull);
      return [200, { merged: true }];
    }
    if (method === "PATCH") Object.assign(pull, { state: body.state });
    return [200, merge ? {} : raw(pull)];
  };
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const sent = await text(req);
    if (req.method !== "GET" && url.pathname.startsWith("/repos/")) calls.push(`${req.method} ${url.pathname.replace("/repos/me/repo", "")}`);
    const [status, reply] = await answer(req.method ?? "GET", url, sent ? JSON.parse(sent) : {});
    res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(reply));
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });

  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const secrets = Object.fromEntries(["ANTHROPIC_API_KEY", "GITHUB_TOKEN", "SONAR_TOKEN"].map((name) => [name, randomBytes(16).toString("hex")]));
  const settings: Settings = {
    ...readSettings("test", root, { ...secrets, GITHUB_REPO: "me/repo", CLAUDE_PROGRAM: join(bin, "claude") }),
    urls: { github: base, sonar: base, osv: base, registry: base },
    lastCallMs: 0,
    maxTasks: 10,
    pauseMs: 20,
    pollMs: 20,
    gateTimeoutMs: 300,
    ...options.settings,
  };
  const start = () => {
    const child = spawn(process.execPath, [join(import.meta.dirname, "crew-process.ts")], {
      env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}`, OMEGA_TELEMETRY: "0", DO_NOT_TRACK: "1" },
      stdio: ["pipe", "ignore", "pipe"],
    });
    child.stdin.end(JSON.stringify(settings));
    return child;
  };
  /** Runs a crew to its end. Returns its exit code or the signal that killed it, with what it said on stderr. */
  const runCrew = async (onStart?: (child: ReturnType<typeof start>) => void) => {
    const child = start();
    onStart?.(child);
    const errors = text(child.stderr);
    const [code, signal] = (await once(child, "exit")) as [number | null, string | null];
    return { end: signal ?? code, errors: await errors };
  };
  const night = () => {
    const runs = join(root, "runs");
    const ids = existsSync(runs) ? readdirSync(runs).sort((a, b) => a.localeCompare(b)) : [];
    return { count: ids.length, dir: join(runs, ids.at(-1) ?? "") };
  };
  return {
    root,
    settings,
    secrets: Object.values(secrets),
    pulls,
    calls,
    runCrew,
    nights: () => night().count,
    events: (): LogEvent[] => readLog(join(night().dir, "log.jsonl")),
    nightFile: (file: string) => readFileSync(join(night().dir, file), "utf8"),
    mainFile: (file: string) => git(remote, "show", `main:${file}`),
    branches: () => git(remote, "branch", "--format=%(refname:short)").split("\n"),
  };
}

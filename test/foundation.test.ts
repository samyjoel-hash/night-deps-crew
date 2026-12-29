import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type RequestListener } from "node:http";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { isRunning, runCommand, stopLeftover } from "../src/command.ts";
import { readJson, writeJson } from "../src/files.ts";
import { Refused, requestJson, RetryLater } from "../src/http.ts";
import { NightLog, readLog } from "../src/log.ts";
import { readSettings, withoutSecrets } from "../src/settings.ts";

function tempDir(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "night-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function serve(t: TestContext, listener: RequestListener): Promise<string> {
  const server = createServer(listener).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/thing`;
}

test("the log survives a line cut short by a crash and keeps counting", (t) => {
  const file = join(tempDir(t), "log.jsonl");
  const first = new NightLog(file);
  first.write("scout", "survey.started");
  first.close();
  appendFileSync(file, '{"seq":2,"at":"2026');

  const second = new NightLog(file);
  second.write("keeper", "task.started", { name: "lodash" }, "lodash-4.18.1");
  second.close();
  const events = readLog(file);
  assert.deepEqual(events.map((event) => [event.seq, event.who, event.kind, event.task]), [
    [1, "scout", "survey.started", undefined],
    [2, "keeper", "task.started", "lodash-4.18.1"],
  ]);
  for (const event of events) assert.equal(new Date(event.at).toISOString(), event.at);
});

test("a secret never reaches the log", (t) => {
  const file = join(tempDir(t), "log.jsonl");
  const secret = randomBytes(20).toString("hex");
  const log = new NightLog(file, [secret, ""]);
  log.write("crew", "error", { message: `bad token ${secret}!` });
  log.close();
  assert.ok(!readFileSync(file, "utf8").includes(secret));
  assert.deepEqual(readLog(file)[0]?.data, { message: "bad token [secret]!" });
});

test("a command reports its lines, output and exit code", async (t) => {
  const lines: string[] = [];
  const result = await runCommand(process.execPath, ["-e", "console.log('one'); console.log('two'); process.exit(3)"], {
    cwd: tempDir(t),
    timeoutMs: 10_000,
    onLine: (line) => lines.push(line),
  });
  assert.deepEqual([result.code, result.timedOut, result.stdout, lines], [3, false, "one\ntwo\n", ["one", "two"]]);
});

test("a command that hangs is stopped with everything it started", async (t) => {
  const dir = tempDir(t);
  const result = await runCommand("/bin/sh", ["-c", "sleep 60 & echo $!; wait"], { cwd: dir, timeoutMs: 1_000, pidFile: join(dir, "pid.json") });
  assert.equal(result.timedOut, true);
  assert.ok(result.ms < 10_000);
  const pid = Number(result.stdout.trim());
  assert.ok(pid > 0);
  // The system may take a moment to clear away a process that was just stopped.
  for (let tries = 0; tries < 40 && isRunning({ pid, started: "" }); tries += 1) await sleep(50);
  assert.throws(() => process.kill(pid, 0));
  assert.equal(existsSync(join(dir, "pid.json")), false);
});

test("a missing program is a failed command, not a crash", async (t) => {
  const result = await runCommand("no-such-program-here", [], { cwd: tempDir(t), timeoutMs: 1_000 });
  assert.equal(result.code, null);
  assert.match(result.stderr, /ENOENT/);
});

const noPs = spawnSync("/bin/ps", ["-p", String(process.pid)]).status !== 0 && "this sandbox does not allow /bin/ps";

test("a restarted crew stops what the last one left running, but not a stranger with the same pid", { skip: noPs }, async (t) => {
  const pidFile = join(tempDir(t), "pid.json");
  const running = runCommand("/bin/sleep", ["60"], { cwd: tempDir(t), timeoutMs: 20_000, pidFile });
  assert.equal(stopLeftover(pidFile), true);
  assert.equal((await running).timedOut, false);
  writeJson(pidFile, { pid: process.pid, started: "another time" });
  assert.equal(stopLeftover(pidFile), false);
  assert.equal(readJson(pidFile), undefined);
});

test("a busy service is tried again, then left for later", async (t) => {
  let calls = 0;
  const url = await serve(t, (_req, res) => {
    calls += 1;
    if (calls < 3) res.writeHead(503).end();
    else res.end('{"ok":true}');
  });
  assert.deepEqual(await requestJson(url, { pauseMs: 1 }), { ok: true });
  calls = 0;
  await assert.rejects(requestJson(url, { pauseMs: 1, tries: 2 }), RetryLater);
});

test("a rate limit says when to come back, and a refusal is final", async (t) => {
  let calls = 0;
  const limited = await serve(t, (_req, res) => {
    calls += 1;
    res.writeHead(429, { "retry-after": "60" }).end();
  });
  await assert.rejects(requestJson(limited), (error) => error instanceof RetryLater && (error.until?.getTime() ?? 0) > Date.now() + 50_000);
  assert.equal(calls, 1);
  const refused = await serve(t, (_req, res) => res.writeHead(422).end("no"));
  await assert.rejects(requestJson(refused), (error) => error instanceof Refused && error.status === 422);
});

test("a service that never answers is left for later", async (t) => {
  const url = await serve(t, () => {});
  await assert.rejects(requestJson(url, { timeoutMs: 50, tries: 1 }), RetryLater);
});

test("settings name every missing secret and keep the caps editable", () => {
  const env = { ANTHROPIC_API_KEY: "a", GITHUB_TOKEN: "g", SONAR_TOKEN: "s" };
  assert.throws(() => readSettings("night", "/repo", { GITHUB_TOKEN: "g" }), /ANTHROPIC_API_KEY, SONAR_TOKEN in \.env/);
  assert.equal(readSettings("night", "/repo", env).spendCapUsd, 2);
  assert.equal(readSettings("test", "/repo", env).spendCapUsd, 0.5);
  assert.equal(readSettings("night", "/repo", { ...env, NIGHT_SPEND_CAP_USD: "3.5" }).spendCapUsd, 3.5);
  assert.throws(() => readSettings("night", "/repo", { ...env, NIGHT_SPEND_CAP_USD: "lots" }), /NIGHT_SPEND_CAP_USD/);
});

test("tools get an environment without the crew's secrets", () => {
  const env = withoutSecrets({ PATH: "/bin", ANTHROPIC_API_KEY: "a", GITHUB_TOKEN: "g", SONAR_TOKEN: "s" });
  assert.deepEqual(env, { PATH: "/bin", npm_config_ignore_scripts: "true", npm_config_save_exact: "true" });
});

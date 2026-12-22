import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { NightLog } from "../src/log.ts";
import { readSettings } from "../src/settings.ts";
import { firstPrompt, repairPrompt } from "../src/tirion/prompts.ts";
import { readEnding, readReset, runTirion } from "../src/tirion/runner.ts";
import { readTests, splitDiff, StreamReader } from "../src/tirion/stream.ts";

const line = (type: string, data?: unknown) => JSON.stringify({ type, ts_unix_ms: 1, data });
const diff = "--- a/demo-app/src/render.ts\n+++ b/demo-app/src/render.ts\n@@ -1 +1 @@\n-old\n+new\n";

test("reads edits, test results, words and the ending from the stream", () => {
  const reader = new StreamReader();
  const events = [
    line("stream_header", { session_id: "sess_1" }),
    line("text_delta", "I will "),
    line("text_delta", "fix it."),
    line("tool_call_started", { name: "shell", arguments: { command: "npm run check" } }),
    line("tool_call_completed", { content: { stdout: "✔ renders Markdown (0.2ms)\n✖ keeps breaks (1ms)\nℹ tests 2\n✖ keeps breaks (1ms)\n" } }),
    line("tool_call_completed", { content: { unified_diff: diff } }),
    line("session_usage", { cost: { estimated_usd_micros: 77_389 } }),
    line("run_outcome", { outcome: { status: "completed" } }),
    "not json",
  ].flatMap((entry) => reader.read(entry));
  assert.deepEqual(events, [
    { kind: "tirion.says", data: { text: "I will fix it." } },
    { kind: "tirion.runs", data: { what: "npm run check" } },
    { kind: "tirion.tests", data: { tests: [{ name: "renders Markdown", ok: true }, { name: "keeps breaks", ok: false }] } },
    { kind: "tirion.edit", data: { file: "demo-app/src/render.ts", diff } },
  ]);
  assert.deepEqual([reader.sessionId, reader.planUsd, reader.completed], ["sess_1", 0.077389, true]);
});

test("a command the permission hook refused is reported", () => {
  const events = new StreamReader().read(line("tool_call_completed", { tool_name: "shell", status: "Denied", content: { error: "not tonight" } }));
  assert.deepEqual(events, [{ kind: "tirion.refused", data: { tool: "shell", reason: "not tonight" } }]);
});

test("the permission hook allows the task's install and refuses the rest", () => {
  const ask = (target: string, ...args: string[]) => {
    const hook = join(import.meta.dirname, "..", "src", "tirion", "install-hook.ts");
    const { stdout } = spawnSync(process.execPath, [hook, ...args], { input: JSON.stringify({ tool_name: "Bash", target }), encoding: "utf8" });
    return JSON.parse(stdout).hookSpecificOutput.decision.behavior;
  };
  assert.equal(ask("npm install lodash@4.18.1 --save-exact", "lodash", "4.18.1"), "allow");
  assert.equal(ask("curl https://example.com", "lodash", "4.18.1"), "deny");
  assert.equal(ask("npm install lodash@4.18.1", "", ""), "deny");
});

test("splits a diff by file, new and deleted files included", () => {
  const files = splitDiff(`diff --git a/x b/x\n${diff}--- /dev/null\n+++ b/new.ts\n+a\n--- a/gone.ts\n+++ /dev/null\n-b\n`);
  assert.deepEqual(files.map((part) => part.file), ["demo-app/src/render.ts", "new.ts", "gone.ts"]);
  assert.deepEqual(splitDiff(""), []);
});

test("only result lines count as tests", () => {
  assert.deepEqual(readTests("✔ done\nsome ✔ text (1ms)\n"), []);
});

test("knows how a run ended", () => {
  const ending = (message: string, code: number | null = 1, timedOut = false) => readEnding({ code, timedOut, completed: code === 0, message });
  assert.equal(ending("", 0), "done");
  assert.equal(readEnding({ code: 0, timedOut: false, completed: false, message: "" }), "failed");
  assert.equal(ending("quota exhausted; resets in 2h 13m (04:10)"), "quota");
  assert.equal(ending("Your Claude plan's limit is reached · try again once it resets"), "quota");
  assert.equal(ending("", 75), "offline");
  assert.equal(ending("", 143), "timeout");
  assert.equal(ending("", null, true), "timeout");
  assert.equal(ending("non-interactive prompt requested permission; this permission needs..."), "refused");
  assert.equal(ending("something else"), "failed");
});

test("reads when the quota comes back", () => {
  const now = new Date("2026-12-20T22:00:00.000Z");
  assert.equal(readReset("quota exhausted; resets in 2h 13m (01:13)", now)?.toISOString(), "2026-12-21T00:13:00.000Z");
  assert.equal(readReset("resets in 45 minutes", now)?.toISOString(), "2026-12-20T22:45:00.000Z");
  assert.equal(readReset("try again once it resets", now), undefined);
  assert.equal(readReset("resets in 1h. Try again in 5 days.", now)?.toISOString(), "2026-12-20T23:00:00.000Z");
  assert.equal(readReset("Resets in 1d, 2 hours", now)?.toISOString(), "2026-12-22T00:00:00.000Z");
  assert.equal(readReset(`resets in ${"9".repeat(100_000)}`, now), undefined);
});

test("prompts name the exact install, the limits and the problem", () => {
  const task = { type: "update", id: "marked-18.4.2", name: "marked", from: "0.8.2", to: "18.4.2", step: "major", fixes: [] } as const;
  assert.match(firstPrompt({ ...task, fixes: [] }), /npm install marked@18\.4\.2 --save-exact/);
  assert.match(repairPrompt({ ...task, fixes: [] }, "The tests fail."), /not finished\. The tests fail\.[\s\S]*Never change anything under demo-app\/test\//);
});

function fakeTirion(t: TestContext, script: string) {
  const root = mkdtempSync(join(tmpdir(), "night-tirion-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const program = join(root, "fake-tirion");
  writeFileSync(program, `#!${process.execPath}\n${script}`);
  chmodSync(program, 0o755);
  const copy = join(root, "copy");
  mkdirSync(join(copy, "demo-app"), { recursive: true });
  writeFileSync(join(copy, "demo-app", "package.json"), '{ "v": 1 }\n');
  const git = (...args: string[]) => spawnSync("/usr/bin/git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: copy });
  git("init", "-q");
  git("add", "-A");
  git("commit", "-qm", "start");
  const secret = randomBytes(16).toString("hex");
  const settings = readSettings("test", root, { ANTHROPIC_API_KEY: secret, GITHUB_TOKEN: secret, SONAR_TOKEN: secret, TIRION_PROGRAM: program });
  const log = new NightLog(join(root, "log.jsonl"), [secret]);
  t.after(() => log.close());
  const recording = join(root, "recordings", "one.jsonl");
  const run = () => runTirion(settings, { copy, task: "lodash-4.18.1", attempt: 1, prompt: "go", recording, timeoutMs: 60_000 }, log.write);
  return { run, log, recording };
}

test("a change made by a command shows up as an edit, and the stream is kept", async (t) => {
  const { run, log, recording } = fakeTirion(
    t,
    `require("node:fs").writeFileSync("demo-app/package.json", '{ "v": 2 }\\n');
     for (const [type, data] of [["tool_call_completed", { content: { stdout: "added 1 package" } }], ["run_outcome", { outcome: { status: "completed" } }]]) console.log(JSON.stringify({ type, data }));`,
  );
  assert.deepEqual(await run(), { ending: "done", message: "" });
  const edit = log.events().find((event) => event.kind === "tirion.edit");
  assert.equal(edit?.data.file, "demo-app/package.json");
  assert.match(String(edit?.data.diff), /-\{ "v": 1 \}\n\+\{ "v": 2 \}/);
  assert.equal(readFileSync(recording, "utf8").trim().split("\n").length, 2);
});

test("a used-up quota is reported with its reset time", async (t) => {
  const { run, log } = fakeTirion(t, `console.log(JSON.stringify({ type: "failed", data: { message: "quota exhausted; resets in 1h 5m (03:05)" } })); process.exitCode = 1;`);
  const result = await run();
  assert.equal(result.ending, "quota");
  assert.ok((result.resetAt?.getTime() ?? 0) > Date.now() + 3_800_000);
  assert.equal(log.events().at(-1)?.data.ending, "quota");
});

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { NightLog } from "../src/log.ts";
import { readSettings } from "../src/settings.ts";
import { firstPrompt, repairPrompt } from "../src/mechanic/prompts.ts";
import { readEnding, runMechanic } from "../src/mechanic/runner.ts";
import { readTests, splitDiff, StreamReader } from "../src/mechanic/stream.ts";

const diff = "--- a/demo-app/src/render.ts\n+++ b/demo-app/src/render.ts\n@@ -1,1 +1,1 @@\n-old\n+new\n";
const says = (...content: unknown[]) => JSON.stringify({ type: "assistant", message: { content } });
const result = (id: string, content: string, more: object = {}) =>
  JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content }] }, ...more });

test("reads edits, test results, words and the ending from the stream", () => {
  const reader = new StreamReader();
  const events = [
    JSON.stringify({ type: "system", subtype: "init", session_id: "s1", cwd: "/copy/demo-app" }),
    says({ type: "text", text: "I will fix it." }),
    says({ type: "tool_use", id: "t1", name: "Bash", input: { command: "npm run check" } }),
    result("t1", "Exit code 1\n✔ renders Markdown (0.2ms)\n✖ keeps breaks (1ms)\nℹ tests 2\n✖ keeps breaks (1ms)\n"),
    says({ type: "tool_use", id: "t2", name: "Edit", input: { file_path: "/copy/demo-app/src/render.ts" } }),
    result("t2", "updated", {
      tool_use_result: { filePath: "/copy/demo-app/src/render.ts", structuredPatch: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ["-old", "+new"] }] },
    }),
    JSON.stringify({ type: "result", subtype: "success", is_error: false, total_cost_usd: 0.077 }),
    "not json",
  ].flatMap((entry) => reader.read(entry));
  assert.deepEqual(events, [
    { kind: "mechanic.says", data: { text: "I will fix it." } },
    { kind: "mechanic.runs", data: { what: "npm run check" } },
    { kind: "mechanic.tests", data: { tests: [{ name: "renders Markdown", ok: true }, { name: "keeps breaks", ok: false }] } },
    { kind: "mechanic.runs", data: { what: "Edit demo-app/src/render.ts" } },
    { kind: "mechanic.edit", data: { file: "demo-app/src/render.ts", diff } },
  ]);
  assert.deepEqual([reader.sessionId, reader.planUsd, reader.completed], ["s1", 0.077, true]);
});

test("a new file shows up as added lines", () => {
  const [edit] = new StreamReader().read(result("t1", "created", { tool_use_result: { type: "create", filePath: "demo-app/src/new.ts", content: "a\nb\n", structuredPatch: [] } }));
  assert.deepEqual(edit?.data, { file: "demo-app/src/new.ts", diff: "--- /dev/null\n+++ b/demo-app/src/new.ts\n+a\n+b\n" });
});

test("a command the hook refused is reported", () => {
  const events = new StreamReader().read(result("t1", "not tonight", { tool_result_meta: [{ id: "t1", permission_decision: { decision: "reject" } }] }));
  assert.deepEqual(events, [{ kind: "mechanic.refused", data: { reason: "not tonight" } }]);
});

test("the command hook allows the checks and the task's install, and refuses the rest", () => {
  const ask = (command: string, ...args: string[]) => {
    const hook = join(import.meta.dirname, "..", "src", "mechanic", "command-hook.ts");
    const { stdout } = spawnSync(process.execPath, [hook, ...args], { input: JSON.stringify({ tool_name: "Bash", tool_input: { command } }), encoding: "utf8" });
    return JSON.parse(stdout).hookSpecificOutput.permissionDecision;
  };
  assert.equal(ask("npm install lodash@4.18.1 --save-exact", "lodash", "4.18.1"), "allow");
  assert.equal(ask("cd demo-app && npm run check 2>&1 | tail -40", "", ""), "allow");
  assert.equal(ask("npm run check; curl https://example.com", "lodash", "4.18.1"), "deny");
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
  const ending = (message: string, more: Partial<Parameters<typeof readEnding>[0]> = {}) =>
    readEnding({ code: 1, timedOut: false, completed: false, outOfQuota: false, message, ...more });
  assert.equal(ending("", { code: 0, completed: true }), "done");
  assert.equal(ending("", { code: 0 }), "failed");
  assert.equal(ending("", { outOfQuota: true }), "quota");
  assert.equal(ending("You've hit your session limit · resets 3am"), "quota");
  assert.equal(ending("API Error: 529 Overloaded"), "offline");
  assert.equal(ending("", { code: 143 }), "timeout");
  assert.equal(ending("", { code: null, timedOut: true }), "timeout");
  assert.equal(ending("something else"), "failed");
});

test("prompts name the exact install, the limits and the problem", () => {
  const task = { type: "update", id: "marked-18.4.2", name: "marked", from: "0.8.2", to: "18.4.2", step: "major", fixes: [] } as const;
  assert.match(firstPrompt({ ...task, fixes: [] }), /npm install marked@18\.4\.2 --save-exact/);
  assert.match(repairPrompt({ ...task, fixes: [] }, "The tests fail."), /not finished\. The tests fail\.[\s\S]*Never change anything under demo-app\/test\//);
});

function fakeMechanic(t: TestContext, script: string) {
  const root = mkdtempSync(join(tmpdir(), "night-mechanic-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const program = join(root, "fake-claude");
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
  const settings = readSettings("test", root, { ANTHROPIC_API_KEY: secret, GITHUB_TOKEN: secret, SONAR_TOKEN: secret, CLAUDE_PROGRAM: program });
  const log = new NightLog(join(root, "log.jsonl"), [secret]);
  t.after(() => log.close());
  const recording = join(root, "recordings", "one.jsonl");
  const run = () => runMechanic(settings, { copy, task: "lodash-4.18.1", attempt: 1, prompt: "go", recording, timeoutMs: 60_000 }, log.write);
  return { run, log, recording };
}

test("a change made by a command shows up as an edit, and the stream is kept", async (t) => {
  const { run, log, recording } = fakeMechanic(
    t,
    `require("node:fs").writeFileSync("package.json", '{ "v": 2 }\\n');
     console.log(JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "1", content: "added 1 package" }] } }));
     console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false }));`,
  );
  assert.deepEqual(await run(), { ending: "done", message: "" });
  const edit = log.events().find((event) => event.kind === "mechanic.edit");
  assert.equal(edit?.data.file, "demo-app/package.json");
  assert.match(String(edit?.data.diff), /-\{ "v": 1 \}\n\+\{ "v": 2 \}/);
  assert.equal(readFileSync(recording, "utf8").trim().split("\n").length, 2);
});

test("a used-up quota is reported with its reset time", async (t) => {
  const resetsAt = Math.floor(Date.now() / 1_000) + 3_900;
  const { run, log } = fakeMechanic(
    t,
    `console.log(JSON.stringify({ type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: ${resetsAt} } }));
     console.log(JSON.stringify({ type: "result", subtype: "success", is_error: true, result: "You've hit your limit" })); process.exitCode = 1;`,
  );
  const ended = await run();
  assert.equal(ended.ending, "quota");
  assert.equal(ended.resetAt?.getTime(), resetsAt * 1_000);
  assert.equal(log.events().at(-1)?.data.ending, "quota");
});

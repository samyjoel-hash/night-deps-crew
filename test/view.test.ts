import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Data, LogEvent, Who } from "../src/log.ts";
import { clean, green, red, Renderer } from "../src/view/render.ts";
import { latestLog, Tail } from "../src/view/tail.ts";

const event = (who: Who, kind: string, data: Data = {}, task = "marked-18.4.2"): LogEvent => ({ seq: 1, at: "2026-12-20T22:00:00.000Z", who, kind, data, task });

test("each window shows only its own work, and the task it is on", () => {
  const window = new Renderer("mechanic");
  assert.deepEqual(window.render(event("keeper", "gate.read", { status: "OK" })), []);
  assert.equal(window.task, "");
  assert.match(window.render(event("mechanic", "mechanic.started", { attempt: 1, model: "claude-sonnet-5-5" })).join(), /Run 1 with claude-sonnet-5-5/);
  assert.equal(window.task, "marked-18.4.2");
});

test("an edit shows the file, then removed lines in red and added lines in green", () => {
  const diff = "--- a/src/render.ts\n+++ b/src/render.ts\n@@ -1 +1 @@\n-old\n+new\n";
  const lines = new Renderer("mechanic").render(event("mechanic", "mechanic.edit", { file: "src/render.ts", diff }));
  assert.match(lines[0] ?? "", /src\/render\.ts/);
  assert.deepEqual(lines.slice(2).map((line) => line.trim()), [red("-old"), green("+new")]);
});

test("failing tests are red, and are shown again when they turn green", () => {
  const window = new Renderer("mechanic");
  const tests = (...results: [string, boolean][]) => window.render(event("mechanic", "mechanic.tests", { tests: results.map(([name, ok]) => ({ name, ok })) })).join("\n");
  assert.ok(tests(["links", true], ["breaks", false], ["test/a.test.ts", false]).includes(red("✖ breaks")));
  const after = tests(["links", true], ["breaks", true]);
  assert.ok(after.includes(green("✔ breaks (was red)")));
  assert.ok(after.includes(green("✔ test/a.test.ts (was red)")));
  assert.ok(!after.includes("links"));
});

test("text from the log cannot steer the terminal", () => {
  assert.equal(clean("a\u001b[2Jb\u0007\u009bc"), "a[2Jbc");
});

test("follows the newest log, and waits for a line to be whole", (t) => {
  const root = mkdtempSync(join(tmpdir(), "night-view-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.equal(latestLog(root), undefined);
  mkdirSync(join(root, "runs", "night-1"), { recursive: true });
  const file = join(root, "runs", "night-1", "log.jsonl");
  const line = `${JSON.stringify(event("scout", "survey.started", { note: "café" }))}\n`;
  writeFileSync(file, line.slice(0, 30));
  const tail = new Tail(latestLog(root) ?? "");
  assert.deepEqual(tail.next(), []);
  appendFileSync(file, line.slice(30));
  assert.deepEqual(tail.next().map((entry) => [entry.kind, entry.data.note]), [["survey.started", "café"]]);
  assert.deepEqual(tail.next(), []);
});

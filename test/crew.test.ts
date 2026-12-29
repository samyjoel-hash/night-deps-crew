import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { test } from "node:test";
import type { LogEvent } from "../src/log.ts";
import { makeWorld } from "./fixtures/world.ts";

const MINUTE = 60_000;

const results = (events: LogEvent[]) =>
  events.filter((event) => event.kind === "task.finished").map((event) => [event.task, event.data.result]);

test("a quiet night: every update is repaired, checked, merged and cleaned up", { timeout: MINUTE }, async (t) => {
  const world = await makeWorld(t);
  const { end, errors } = await world.runCrew();
  assert.equal(end, 0, errors);
  // The model picks the last task on the list, which is the major update.
  assert.deepEqual(results(world.events()), [["beta-2.0.0", "merged"], ["alpha-1.2.0", "merged"]]);
  assert.deepEqual(world.calls, ["POST /pulls", "PUT /pulls/1/merge", "POST /pulls", "PUT /pulls/2/merge"]);
  assert.deepEqual(JSON.parse(world.mainFile("demo-app/package.json")).dependencies, { alpha: "1.2.0", beta: "2.0.0" });
  assert.match(world.mainFile("demo-app/src/app.js"), /beta two/);
  assert.deepEqual(world.branches(), ["main"]);
  const checks = world.events().filter((event) => event.kind === "check.finished" && event.task === "beta-2.0.0");
  assert.deepEqual(checks.map((event) => event.data.ok), [false, true]);
  for (const secret of world.secrets) assert.ok(!world.nightFile("log.jsonl").includes(secret));
  const note = world.nightFile("handover.md");
  assert.match(note, /A quiet one\.[\s\S]*beta 1\.0\.0 → 2\.0\.0 · fixes GHSA-beta · code repaired in app\.js \(\[pull request\]/);
  assert.match(world.nightFile("handover.html"), /<audio controls src="handover\.m4a">/);
  assert.equal(world.nightFile("handover.m4a"), "Good morning. 0 for you, 0 failed, 2 merged.");
});

test("killed just after a merge, before it heard back: the merge is not repeated", { timeout: MINUTE }, async (t) => {
  let child: ChildProcess | undefined;
  let kills = 0;
  const world = await makeWorld(t, {
    afterEffect: (what) => {
      if (what === "merged" && kills === 0) {
        kills += 1;
        child?.kill("SIGKILL");
      }
    },
  });
  const first = await world.runCrew((started) => {
    child = started;
  });
  assert.equal(first.end, "SIGKILL");
  assert.deepEqual(results(world.events()), []);

  const second = await world.runCrew();
  assert.equal(second.end, 0, second.errors);
  assert.equal(world.nights(), 1);
  assert.deepEqual(world.calls, ["POST /pulls", "PUT /pulls/1/merge", "POST /pulls", "PUT /pulls/2/merge"]);
  assert.deepEqual(results(world.events()), [["beta-2.0.0", "merged"], ["alpha-1.2.0", "merged"]]);
  const merged = world.events().find((event) => event.kind === "task.merged");
  assert.equal(merged?.data.already, true);
  const starts = world.events().filter((event) => event.kind === "crew.started");
  assert.deepEqual(starts.map((event) => [event.data.start, event.data.resumesAt]), [[1, undefined], [2, "settle"]]);
  // The mechanic's finished work was saved, so it was not asked again.
  assert.equal(world.events().filter((event) => event.kind === "mechanic.started" && event.task === "beta-2.0.0").length, 2);
});

test("killed just after opening a pull request: the same one is used, not a second", { timeout: MINUTE }, async (t) => {
  let child: ChildProcess | undefined;
  let kills = 0;
  const world = await makeWorld(t, {
    afterEffect: (what) => {
      if (what === "opened" && kills === 0) {
        kills += 1;
        child?.kill("SIGKILL");
      }
    },
  });
  await world.runCrew((started) => {
    child = started;
  });
  const second = await world.runCrew();
  assert.equal(second.end, 0, second.errors);
  assert.equal(world.pulls.length, 2);
  assert.deepEqual(world.events().filter((event) => event.kind === "pull.opened").map((event) => [event.data.number, event.data.reused]), [[1, true], [2, false]]);
});

test("killed again and again while the mechanic works: the night still ends well", { timeout: MINUTE }, async (t) => {
  const world = await makeWorld(t, { mechanic: { ms: 400 } });
  for (let kill = 1; kill <= 3; kill += 1) {
    const run = await world.runCrew((child) => {
      setTimeout(() => child.kill("SIGKILL"), 1_200 + kill * 150);
    });
    assert.equal(run.end, "SIGKILL", run.errors);
  }
  const last = await world.runCrew();
  assert.equal(last.end, 0, last.errors);
  assert.deepEqual(results(world.events()).map(([, result]) => result), ["merged", "merged"]);
  assert.equal(new Set(world.pulls.map((pull) => pull.branch)).size, world.pulls.length);
});

test("a repair that never works closes nothing it did not open, and says why", { timeout: MINUTE }, async (t) => {
  const world = await makeWorld(t, { mechanic: { repairs: false } });
  const { end, errors } = await world.runCrew();
  assert.equal(end, 0, errors);
  assert.deepEqual(results(world.events()), [["beta-2.0.0", "failed"], ["alpha-1.2.0", "merged"]]);
  const failed = world.events().find((event) => event.kind === "task.finished");
  assert.equal(failed?.data.reason, "npm run check fails (1 failing tests).");
  assert.equal(world.pulls.length, 1);
});

test("a failed quality gate is never merged, and its pull request is closed", { timeout: MINUTE }, async (t) => {
  const world = await makeWorld(t, { gate: "ERROR", settings: { maxTasks: 1 } });
  const { end, errors } = await world.runCrew();
  assert.equal(end, 0, errors);
  assert.deepEqual(results(world.events()), [["beta-2.0.0", "failed"]]);
  assert.deepEqual(world.pulls.map((pull) => [pull.state, pull.merged_at]), [["closed", null]]);
  assert.ok(!world.calls.some((call) => call.startsWith("PUT")));
  assert.deepEqual(world.branches(), ["main"]);
});

test("no gate result is not a pass", { timeout: MINUTE }, async (t) => {
  const world = await makeWorld(t, { gate: "NONE", settings: { maxTasks: 1 } });
  const { end, errors } = await world.runCrew();
  assert.equal(end, 0, errors);
  const finished = world.events().find((event) => event.kind === "task.finished");
  assert.equal(finished?.data.result, "failed");
  assert.match(String(finished?.data.reason), /no quality gate result/);
  assert.ok(!world.calls.some((call) => call.startsWith("PUT")));
});

test("a change to the tests is thrown away", { timeout: MINUTE }, async (t) => {
  const world = await makeWorld(t, { mechanic: { touchesTests: true }, settings: { maxTasks: 1 } });
  const { end, errors } = await world.runCrew();
  assert.equal(end, 0, errors);
  assert.deepEqual(results(world.events()), [["beta-2.0.0", "failed"]]);
  assert.match(String(world.events().find((event) => event.kind === "change.rejected")?.data.reason), /demo-app\/test\/app\.test\.js/);
  assert.equal(world.pulls.length, 0);
});

test("when the spend cap is reached, the safest task goes first without the model", { timeout: MINUTE }, async (t) => {
  const world = await makeWorld(t, { settings: { maxTasks: 1, spendCapUsd: 0.001 } });
  const { end, errors } = await world.runCrew();
  assert.equal(end, 0, errors);
  assert.deepEqual(results(world.events()), [["alpha-1.2.0", "merged"]]);
  assert.match(String(world.events().find((event) => event.kind === "model.failed")?.data.message), /spend cap/);
  assert.ok(!world.events().some((event) => event.kind === "model.started"));
});

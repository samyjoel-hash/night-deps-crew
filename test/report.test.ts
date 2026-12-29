import assert from "node:assert/strict";
import { test } from "node:test";
import { jsonObjectIn } from "../src/json-text.ts";
import type { Data, LogEvent, Who } from "../src/log.ts";
import { gatherFacts } from "../src/report/facts.ts";
import { toHtml, toMarkdown } from "../src/report/pages.ts";
import { duration, fill, plainWords, type Words, wordsProblem } from "../src/report/words.ts";

function logOf(...entries: [minute: number, who: Who, kind: string, data?: Data, task?: string][]): LogEvent[] {
  return entries.map(([minute, who, kind, data = {}, task], index) => ({
    seq: index + 1,
    at: new Date(Date.UTC(2026, 11, 20, 22, minute)).toISOString(),
    who,
    kind,
    data,
    ...(task ? { task } : {}),
  }));
}

const update = (name: string, from: string, to: string, fixes: string[]) => ({ type: "update", id: `${name}-${to}`, name, from, to, step: "minor", fixes: fixes.map((id) => ({ id, summary: "" })) });

const events = logOf(
  [0, "crew", "crew.started", { night: "night-1", mode: "night", spendCapUsd: 2 }],
  [1, "crew", "model.started", { call: "a", maxUsd: 0.05 }],
  [1, "crew", "model.finished", { call: "a", usd: 0.01 }],
  [2, "scout", "task.picked", { task: update("marked", "0.8.2", "18.4.2", ["GHSA-1", "GHSA-2"]) }, "marked-18.4.2"],
  [2, "mechanic", "mechanic.started", {}, "marked-18.4.2"],
  [5, "mechanic", "mechanic.finished", { planUsd: 0.36 }, "marked-18.4.2"],
  [6, "keeper", "check.finished", { ok: true, files: ["demo-app/package.json", "demo-app/src/render.ts"] }, "marked-18.4.2"],
  [8, "keeper", "gate.read", { status: "OK" }, "marked-18.4.2"],
  [9, "keeper", "task.finished", { title: "Update marked from 0.8.2 to 18.4.2", result: "merged", reason: "", url: "https://example.com/pull/7" }, "marked-18.4.2"],
  [10, "crew", "crew.started", { night: "night-1", mode: "night", spendCapUsd: 2 }],
  [12, "scout", "task.picked", { task: update("express", "4.22.3", "5.3.0", []) }, "express-5.3.0"],
  [20, "keeper", "task.finished", { title: "Update express from 4.22.3 to 5.3.0", result: "failed", reason: "npm run check fails <b>badly</b>", url: "" }, "express-5.3.0"],
  [21, "scout", "waiting", { reason: "nothing to do; Scout looks again later" }],
  [51, "scout", "survey.started"],
  [60, "crew", "shift.ended"],
  [60, "scout", "gate.main", { status: "ERROR", failed: ["new_security_rating is 3, limit 1"] }],
);

test("every figure is worked out from the log", () => {
  const facts = gatherFacts(events);
  assert.deepEqual(
    [facts.merged.length, facts.failed.length, facts.restarts, facts.fixes, facts.runMs, facts.idleMs, facts.agentUsd, facts.planUsd, facts.mechanicRuns, facts.mainGate],
    [1, 1, 1, 2, 3_600_000, 1_800_000, 0.01, 0.36, 1, "ERROR"],
  );
  assert.deepEqual(facts.merged[0]?.repaired, ["demo-app/src/render.ts"]);
  assert.equal(facts.needs.length, 2);
});

test("the report keeps its order and tells the bad news first", () => {
  const facts = gatherFacts(events);
  const note = toMarkdown(facts, fill(plainWords(facts), facts), undefined);
  const order = ["## Needs a human", "## What failed, and why", "npm run check fails", "## What was done", "marked 0.8.2 → 18.4.2 · fixes GHSA-1, GHSA-2 · code repaired in render.ts", "**Run time:** 1 hour, of which 30 minutes idle", "**Restarts:** 1", "$0.0100 of a $2.00 cap", "**Quality gate on main:** ERROR"];
  const places = order.map((part) => note.indexOf(part));
  assert.ok(!places.includes(-1), `missing: ${order[places.indexOf(-1)]}`);
  assert.deepEqual(places, [...places].sort((a, b) => a - b));
  assert.match(note, /no voice note/);
  assert.ok(toHtml(facts, plainWords(facts), undefined).includes("&lt;b&gt;badly&lt;/b&gt;"));
});

test("the model's words are refused when they bring their own numbers or hide bad news", () => {
  const facts = gatherFacts(events);
  const good: Words = { opening: "It rained.", closing: "Bye.", voice: "Good morning. {needs} for you, {failed} failed, {merged} merged." };
  assert.equal(wordsProblem(good, facts), undefined);
  assert.equal(fill(good, facts).voice, "Good morning. 2 for you, 1 failed, 1 merged.");
  assert.match(wordsProblem({ ...good, opening: "I fixed 12 things." }, facts) ?? "", /number/);
  assert.match(wordsProblem({ ...good, opening: "I fixed twelve things." }, facts) ?? "", /number/);
  assert.match(wordsProblem({ ...good, closing: "{salary} please." }, facts) ?? "", /placeholder/);
  assert.match(wordsProblem({ ...good, voice: "Good morning. {merged} merged, {needs} for you." }, facts) ?? "", /failed/);
  assert.match(wordsProblem({ ...good, voice: "Good morning. {merged} merged, {failed} failed." }, facts) ?? "", /needs a person/);
  assert.match(wordsProblem({ ...good, closing: "<script>" }, facts) ?? "", /markup/);
  assert.match(wordsProblem({ opening: "Hi." } as Words, facts) ?? "", /missing/);
});

test("the plain words pass the same check", () => {
  const facts = gatherFacts(events);
  assert.equal(wordsProblem(plainWords(facts), facts), undefined);
});

test("finds the JSON in a model's answer", () => {
  assert.equal(jsonObjectIn('Sure! {"id": "a", "why": {"x": 1}} Hope that helps.'), '{"id": "a", "why": {"x": 1}}');
  assert.equal(jsonObjectIn("no json } here {"), undefined);
  assert.equal(jsonObjectIn(`{${"{".repeat(100_000)}`), undefined);
});

test("durations read naturally", () => {
  assert.deepEqual([0, 60_000, 3_600_000, 22_260_000].map(duration), ["0 minutes", "1 minute", "1 hour", "6 hours 11 minutes"]);
});

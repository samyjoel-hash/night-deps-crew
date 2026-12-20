import assert from "node:assert/strict";
import { test } from "node:test";
import type { ModelRequest } from "@future-agi/omega-core";
import { scriptedModel } from "@future-agi/omega-core/testing";
import type { LogEvent, Write } from "../src/log.ts";
import { meteredModel, SpendCapReached, spentUsd } from "../src/model.ts";

function memoryLog() {
  const events: LogEvent[] = [];
  const write: Write = (who, kind, data = {}) => {
    const event = { seq: events.length + 1, at: new Date().toISOString(), who, kind, data };
    events.push(event);
    return event;
  };
  return { events, write };
}

const request = { messages: [{ role: "user", content: "Pick one." }] } as unknown as ModelRequest;

test("logs what each call cost, at the list price", async () => {
  const { events, write } = memoryLog();
  const inner = scriptedModel({ id: "claude-sonnet-5-5", turns: [{ content: "a", usage: { inputTokens: 1_000, outputTokens: 100 } }] });
  await meteredModel(inner, 2, write, () => events).generate(request);
  assert.deepEqual(events.map((event) => event.kind), ["model.started", "model.finished"]);
  assert.equal(spentUsd(events).toFixed(6), "0.003000");
});

test("refuses a call that could pass the cap, before making it", async () => {
  const { events, write } = memoryLog();
  const inner = scriptedModel({ id: "claude-sonnet-5-5", turns: ["a"] });
  await assert.rejects(meteredModel(inner, 0.01, write, () => events).generate(request), SpendCapReached);
  assert.equal(inner.calls, 0);
  assert.deepEqual(events.map((event) => event.kind), ["model.failed"]);
});

test("a call that never came back counts at its worst case", async () => {
  const { events, write } = memoryLog();
  const inner = scriptedModel({ id: "claude-sonnet-5-5", turns: [new Error("connection reset")] });
  await assert.rejects(meteredModel(inner, 2, write, () => events).generate(request), /connection reset/);
  assert.equal(spentUsd(events), events[0]?.data.maxUsd);
  assert.ok(spentUsd(events) > 0.04);
});

test("a model without a known price is refused, since its cost could not be capped", () => {
  const { events, write } = memoryLog();
  assert.throws(() => meteredModel(scriptedModel({ id: "mystery", turns: ["a"] }), 2, write, () => events), /No list price/);
});

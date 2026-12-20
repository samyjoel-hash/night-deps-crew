import assert from "node:assert/strict";
import { test } from "node:test";
import { TicketStore } from "../src/store.ts";
import type { Priority } from "../src/types.ts";
import { hoursBefore, NOW } from "./helpers.ts";

function add(store: TicketStore, subject: string, priority: Priority, openedAt = NOW) {
  return store.open({ subject, requester: "ada@example.com", priority }, openedAt);
}

test("gives every ticket its own random id", () => {
  const store = new TicketStore();
  const ids = Array.from({ length: 50 }, () => add(store, "Same", "low").id);
  assert.equal(new Set(ids).size, 50);
  for (const id of ids) assert.match(id, /^T-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});

test("lists the most urgent first, then the oldest", () => {
  const store = new TicketStore();
  add(store, "low", "low", hoursBefore(9));
  add(store, "new urgent", "urgent", hoursBefore(1));
  add(store, "old urgent", "urgent", hoursBefore(2));
  add(store, "normal", "normal", hoursBefore(5));
  assert.deepEqual(store.list().map((ticket) => ticket.subject), ["old urgent", "new urgent", "normal", "low"]);
});

test("filters by status and priority, and ignores an undefined filter", () => {
  const store = new TicketStore();
  const first = add(store, "first", "high");
  add(store, "second", "high");
  add(store, "third", "low");
  store.close(first.id);
  const subjects = (filter: { status?: string; priority?: string }) => store.list(filter).map((ticket) => ticket.subject);
  assert.deepEqual(subjects({ status: "open", priority: "high" }), ["second"]);
  assert.deepEqual(subjects({ status: "closed", priority: undefined }), ["first"]);
  assert.equal(subjects({}).length, 3);
});

test("counts open tickets for every priority", () => {
  const store = new TicketStore();
  add(store, "one", "high");
  add(store, "two", "high");
  store.close(add(store, "three", "low").id);
  assert.deepEqual(store.countOpenByPriority(), { urgent: 0, high: 2, normal: 0, low: 0 });
});

test("hands out copies, so callers cannot change a stored ticket", () => {
  const store = new TicketStore();
  const { id } = add(store, "Original", "low");
  store.addComment(id, { author: "Robin", body: "Hello", at: NOW.toISOString() });
  const copy = store.get(id);
  assert.ok(copy);
  copy.subject = "Changed";
  copy.comments.length = 0;
  assert.equal(store.get(id)?.subject, "Original");
  assert.equal(store.get(id)?.comments.length, 1);
});

test("answers undefined for a ticket it does not have", () => {
  const store = new TicketStore();
  assert.equal(store.get("T-none"), undefined);
  assert.equal(store.close("T-none"), undefined);
  assert.equal(store.addComment("T-none", { author: "Robin", body: "Hello", at: NOW.toISOString() }), undefined);
});

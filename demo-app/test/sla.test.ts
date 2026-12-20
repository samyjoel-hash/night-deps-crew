import assert from "node:assert/strict";
import { test } from "node:test";
import { describeDue, dueAt, formatDay, isOverdue } from "../src/sla.ts";
import type { Ticket } from "../src/types.ts";
import { hoursBefore, NOW } from "./helpers.ts";

const slaHours = { urgent: 2, high: 8, normal: 24, low: 72 };

function ticket(overrides: Partial<Ticket>): Ticket {
  return {
    id: "T-1",
    subject: "Printer on fire",
    requester: "ada@example.com",
    priority: "urgent",
    status: "open",
    openedAt: NOW.toISOString(),
    comments: [],
    ...overrides,
  };
}

test("a ticket is due its priority's hours after it was opened", () => {
  assert.equal(dueAt(ticket({}), slaHours), "2026-03-10T14:00:00.000Z");
  assert.equal(dueAt(ticket({ priority: "low" }), slaHours), "2026-03-13T12:00:00.000Z");
});

test("only an open ticket past its due time is overdue", () => {
  const openedAt = hoursBefore(3).toISOString();
  assert.equal(isOverdue(ticket({ openedAt }), slaHours, NOW), true);
  assert.equal(isOverdue(ticket({ openedAt, status: "closed" }), slaHours, NOW), false);
  assert.equal(isOverdue(ticket({ openedAt: hoursBefore(2).toISOString() }), slaHours, NOW), false);
});

test("says when a ticket is due in words", () => {
  assert.equal(describeDue(ticket({}), slaHours, NOW), "in 2 hours");
  assert.equal(describeDue(ticket({ openedAt: hoursBefore(5).toISOString() }), slaHours, NOW), "3 hours ago");
});

test("formats days in UTC", () => {
  assert.equal(formatDay("2026-03-10T23:30:00-02:00"), "11 Mar 2026, 01:30 UTC");
});

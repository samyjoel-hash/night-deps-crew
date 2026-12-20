import assert from "node:assert/strict";
import { test } from "node:test";
import { checkComment, checkNewTicket, isWebhookUrl } from "../src/validation.ts";

test("accepts a good ticket and tidies it", () => {
  assert.deepEqual(checkNewTicket({ subject: "  Printer on fire ", requester: "Ada@Example.com", priority: "urgent" }), {
    ok: true,
    value: { subject: "Printer on fire", requester: "ada@example.com", priority: "urgent" },
  });
});

test("priority defaults to normal", () => {
  const checked = checkNewTicket({ subject: "Slow wifi", requester: "ada@example.com" });
  assert.ok(checked.ok);
  assert.equal(checked.value.priority, "normal");
});

test("reports every problem at once", () => {
  const checked = checkNewTicket({ subject: "x", requester: "nobody", priority: "whenever" });
  assert.ok(!checked.ok);
  assert.equal(checked.errors.length, 3);
});

test("survives input that is not an object", () => {
  for (const input of [undefined, null, "text", 42, []]) {
    assert.equal(checkNewTicket(input).ok, false);
    assert.equal(checkComment(input).ok, false);
  }
});

test("limits the length of a comment", () => {
  assert.deepEqual(checkComment({ body: " On my way " }), { ok: true, value: "On my way" });
  assert.equal(checkComment({ body: "a".repeat(5000) }).ok, true);
  assert.equal(checkComment({ body: "a".repeat(5001) }).ok, false);
});

test("knows a webhook URL when it sees one", () => {
  assert.equal(isWebhookUrl("https://hooks.example.com/desk?team=1"), true);
  assert.equal(isWebhookUrl("http://localhost:8080/desk"), true);
  assert.equal(isWebhookUrl("hooks.example.com"), false);
  assert.equal(isWebhookUrl("mailto:desk@example.com"), false);
});

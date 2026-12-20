import assert from "node:assert/strict";
import { text } from "node:stream/consumers";
import { test } from "node:test";
import { notifyNewTicket } from "../src/notify.ts";
import { TicketStore } from "../src/store.ts";
import { NOW, serve } from "./helpers.ts";

const ticket = new TicketStore().open({ subject: "Printer on fire", requester: "ada@example.com", priority: "high" }, NOW);

test("posts the ticket as JSON, without the requester's address", async (t) => {
  let received = { method: "", type: "", body: "" };
  const url = await serve(t, async (req, res) => {
    received = { method: req.method ?? "", type: req.headers["content-type"] ?? "", body: await text(req) };
    res.writeHead(202).end();
  });
  assert.deepEqual(await notifyNewTicket(url, ticket), { delivered: true, status: 202 });
  assert.equal(received.method, "POST");
  assert.match(received.type, /^application\/json/);
  assert.deepEqual(JSON.parse(received.body), {
    event: "ticket.opened",
    id: ticket.id,
    subject: "Printer on fire",
    priority: "high",
  });
});

test("reports a webhook that answers with an error", async (t) => {
  const url = await serve(t, (_req, res) => res.writeHead(503).end());
  assert.deepEqual(await notifyNewTicket(url, ticket), { delivered: false, reason: "webhook answered 503" });
});

test("does not follow a redirect to another address", async (t) => {
  let followed = false;
  const elsewhere = await serve(t, (_req, res) => {
    followed = true;
    res.end();
  });
  const url = await serve(t, (_req, res) => res.writeHead(302, { location: elsewhere }).end());
  assert.deepEqual(await notifyNewTicket(url, ticket), { delivered: false, reason: "webhook answered 302" });
  assert.equal(followed, false);
});

test("gives up on a webhook that never answers", async (t) => {
  const url = await serve(t, () => {});
  const delivery = await notifyNewTicket(url, ticket, 50);
  assert.equal(delivery.delivered, false);
});

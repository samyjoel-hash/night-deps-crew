import assert from "node:assert/strict";
import { test } from "node:test";
import { hoursBefore, NOW, serve, startDesk } from "./helpers.ts";

const printer = { subject: "Printer on fire", requester: "ada@example.com", priority: "urgent" } as const;

test("anyone can open a ticket and gets its due time", async (t) => {
  const desk = await startDesk(t);
  const res = await desk.post("/tickets", printer);
  assert.equal(res.status, 201);
  const [stored] = desk.store.list();
  assert.deepEqual(await res.json(), { ticket: { ...stored, due: "in 4 hours", overdue: false } });
});

test("a bad ticket is refused with the reasons", async (t) => {
  const desk = await startDesk(t);
  const res = await desk.post("/tickets", { ...printer, requester: "nobody" });
  assert.equal(res.status, 400);
  assert.deepEqual(await res.json(), { errors: ["requester must be an email address"] });
  assert.equal((await desk.post("/tickets", "")).status, 400);
  assert.equal((await desk.post("/tickets", "{broken")).status, 400);
  assert.equal(desk.store.list().length, 0);
});

test("opening a ticket calls the webhook, and a broken webhook does not lose the ticket", async (t) => {
  const webhookUrl = await serve(t, (_req, res) => res.writeHead(500).end());
  const desk = await startDesk(t, { webhookUrl });
  const res = await desk.post("/tickets", printer);
  assert.equal(res.status, 201);
  const [stored] = desk.store.list();
  assert.deepEqual(await res.json(), {
    ticket: { ...stored, due: "in 4 hours", overdue: false },
    webhook: { delivered: false, reason: "webhook answered 500" },
  });
});

test("only staff can read, comment on and close tickets", async (t) => {
  const desk = await startDesk(t);
  const { id } = desk.store.open(printer, NOW);
  const statuses = [
    (await desk.get("/tickets")).status,
    (await desk.get(`/tickets/${id}`, { authorization: "Bearer forged" })).status,
    (await desk.post(`/tickets/${id}/comments`, { body: "Hello" })).status,
    (await desk.post(`/tickets/${id}/close`, {})).status,
  ];
  assert.deepEqual(statuses, [401, 401, 401, 401]);
  assert.equal(desk.store.get(id)?.status, "open");
});

test("staff can filter the list", async (t) => {
  const desk = await startDesk(t);
  const late = desk.store.open(printer, hoursBefore(6));
  desk.store.open({ ...printer, priority: "low" }, NOW);
  const res = await desk.get("/tickets?status=open&priority=urgent", desk.staff);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { tickets: [{ ...late, due: "2 hours ago", overdue: true }] });
});

test("a ticket page shows its comments without running their HTML", async (t) => {
  const desk = await startDesk(t);
  const { id } = desk.store.open({ ...printer, subject: "Fire & <b>smoke</b>" }, NOW);
  const comment = { body: "**On my way** <script>alert(1)</script>" };
  assert.equal((await desk.post(`/tickets/${id}/comments`, comment, desk.staff)).status, 201);

  const res = await desk.get(`/tickets/${id}`, { ...desk.staff, accept: "text/html" });
  assert.match(res.headers.get("content-type") ?? "", /^text\/html/);
  const page = await res.text();
  assert.match(page, /<h1>Fire &amp; &lt;b&gt;smoke&lt;\/b&gt;<\/h1>/);
  assert.match(page, /Opened 10 Mar 2026, 12:00 UTC by ada@example\.com/);
  assert.match(page, /<h2>Robin, 10 Mar 2026, 12:00 UTC<\/h2>/);
  assert.match(page, /<strong>On my way<\/strong>/);
  assert.doesNotMatch(page, /<script/i);
});

test("an empty comment is refused", async (t) => {
  const desk = await startDesk(t);
  const { id } = desk.store.open(printer, NOW);
  assert.equal((await desk.post(`/tickets/${id}/comments`, { body: "  " }, desk.staff)).status, 400);
  assert.equal(desk.store.get(id)?.comments.length, 0);
});

test("staff can close a ticket", async (t) => {
  const desk = await startDesk(t);
  const { id } = desk.store.open(printer, NOW);
  assert.equal((await desk.post(`/tickets/${id}/close`, {}, desk.staff)).status, 200);
  assert.equal(desk.store.get(id)?.status, "closed");
  const page = await (await desk.get(`/tickets/${id}`, { ...desk.staff, accept: "text/html" })).text();
  assert.match(page, /<p>Closed\.<\/p>/);
  assert.match(page, /No comments yet/);
});

test("unknown tickets and pages answer 404", async (t) => {
  const desk = await startDesk(t);
  assert.equal((await desk.get("/tickets/T-none", desk.staff)).status, 404);
  assert.equal((await desk.post("/tickets/T-none/comments", { body: "Hello" }, desk.staff)).status, 404);
  assert.equal((await desk.post("/tickets/T-none/close", {}, desk.staff)).status, 404);
  const res = await desk.get("/nowhere/at/all");
  assert.equal(res.status, 404);
  assert.deepEqual(await res.json(), { error: "no such page" });
});

test("an old client is asked to update", async (t) => {
  const desk = await startDesk(t);
  assert.equal((await desk.get("/health", { "x-desk-client": "1.1.9" })).status, 426);
  assert.equal((await desk.get("/health", { "x-desk-client": "unreadable" })).status, 426);
  const res = await desk.get("/health", { "x-desk-client": "1.10.0" });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { name: "Test Desk", open: { urgent: 0, high: 0, normal: 0, low: 0 } });
});

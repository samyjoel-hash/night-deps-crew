import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { issueToken, readToken } from "../src/auth.ts";

const secret = randomBytes(32).toString("hex");
const otherSecret = randomBytes(32).toString("hex");

test("reads back the user it issued a token for", () => {
  assert.deepEqual(readToken(issueToken({ name: "Robin" }, secret), secret), { name: "Robin" });
});

test("refuses expired, forged and malformed tokens", () => {
  assert.equal(readToken(issueToken({ name: "Robin" }, secret, -10), secret), undefined);
  assert.equal(readToken(issueToken({ name: "Robin" }, otherSecret), secret), undefined);
  assert.equal(readToken("not-a-token", secret), undefined);
});

test("refuses an unsigned token", () => {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const unsigned = `${encode({ alg: "none", typ: "JWT" })}.${encode({ name: "Robin" })}.`;
  assert.equal(readToken(unsigned, secret), undefined);
});

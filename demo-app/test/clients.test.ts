import assert from "node:assert/strict";
import { test } from "node:test";
import { clientStatus } from "../src/clients.ts";

test("compares client versions by number, not by text", () => {
  assert.equal(clientStatus("1.10.0", "1.9.0"), "supported");
  assert.equal(clientStatus("v1.9.0", "1.9.0"), "supported");
  assert.equal(clientStatus("1.2.3", "1.9.0"), "outdated");
});

test("a pre-release comes before its release", () => {
  assert.equal(clientStatus("1.9.0-beta.1", "1.9.0"), "outdated");
});

test("does not guess at a version it cannot read", () => {
  assert.equal(clientStatus("latest", "1.9.0"), "unknown");
});

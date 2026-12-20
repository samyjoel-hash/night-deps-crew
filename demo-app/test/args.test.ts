import assert from "node:assert/strict";
import { test } from "node:test";
import { parseArgs } from "../src/args.ts";

test("uses the defaults when no options are given", () => {
  assert.deepEqual(parseArgs([]), { port: 3000, config: "config/desk.yaml", webhook: undefined, help: false });
});

test("reads long and short options", () => {
  const args = parseArgs(["-p", "8080", "--config=other.yaml", "--webhook", "https://hooks.example.com/desk"]);
  assert.deepEqual(args, {
    port: 8080,
    config: "other.yaml",
    webhook: "https://hooks.example.com/desk",
    help: false,
  });
  assert.equal(parseArgs(["-h"]).help, true);
});

test("refuses unknown options and impossible ports", () => {
  assert.throws(() => parseArgs(["--prot", "80"]), /Unknown option: --prot/);
  assert.throws(() => parseArgs(["--port", "http"]), /Not a port number: http/);
  assert.throws(() => parseArgs(["--port", "70000"]), /Not a port number: 70000/);
});

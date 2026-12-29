import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { loadConfig, parseConfig } from "../src/config.ts";

test("loads the shipped config file", () => {
  assert.deepEqual(loadConfig(join(import.meta.dirname, "../config/desk.yaml")), {
    name: "Night Desk",
    minClientVersion: "1.2.0",
    slaHours: { urgent: 2, high: 8, normal: 24, low: 72 },
  });
});

test("fills in missing settings, nested ones included", () => {
  const config = parseConfig("slaHours:\n  urgent: 1\n");
  assert.equal(config.name, "Support Desk");
  assert.deepEqual(config.slaHours, { urgent: 1, high: 12, normal: 48, low: 120 });
});

test("one config never leaks into the next", () => {
  parseConfig("slaHours:\n  urgent: 1\n");
  assert.equal(parseConfig("").slaHours.urgent, 4);
});

test("refuses a file that is not a map, has bad hours or is broken YAML", () => {
  assert.throws(() => parseConfig("- just\n- a list\n"), TypeError);
  assert.throws(() => parseConfig("slaHours:\n  low: soon\n"), /slaHours\.low/);
  assert.throws(() => parseConfig("slaHours:\n  high: 0\n"), /slaHours\.high/);
  assert.throws(() => parseConfig("name: [unclosed"));
});

test("takes a webhook from the config file only when it is a web address", () => {
  assert.equal(parseConfig("webhookUrl: https://hooks.example.com/desk\n").webhookUrl, "https://hooks.example.com/desk");
  assert.throws(() => parseConfig("webhookUrl: nowhere\n"), /Not a webhook URL: nowhere/);
  assert.throws(() => parseConfig("webhookUrl: 5\n"), /Not a webhook URL/);
});

test("reads no config file from outside the app's folder", () => {
  assert.throws(() => loadConfig("../package.json"), /inside the app's folder/);
  assert.throws(() => loadConfig("/etc/hosts"), /inside the app's folder/);
});

test("refuses YAML tags that would build code", () => {
  assert.throws(() => parseConfig("name: !!js/function 'function () { return 1; }'"));
});

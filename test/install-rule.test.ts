import assert from "node:assert/strict";
import { test } from "node:test";
import { isAllowedInstall, typesPackage } from "../src/mechanic/install-rule.ts";

const target = { name: "express", version: "5.3.0" };

test("allows the task's own install, as a model usually writes it", () => {
  for (const command of [
    "npm install express@5.3.0 --save-exact --ignore-scripts --no-fund --no-audit",
    "cd demo-app && npm install express@5.3.0 --save-exact 2>&1 | tail -20",
    "npm i -E express@5.3.0 2>&1",
    "npm install -D @types/express@5.0.6",
    "npm uninstall @types/express --no-audit",
  ]) {
    assert.equal(isAllowedInstall(command, target), true, command);
  }
});

test("refuses other packages, versions and flags", () => {
  for (const command of [
    "npm install",
    "npm install express",
    "npm install express@latest",
    "npm install express@4.22.3",
    "npm install express@5.3.0 left-pad@1.3.0",
    "npm install @types/express@latest",
    "npm install express@5.3.0 --force",
    "npm install express@5.3.0 --registry=https://example.com",
    "npm uninstall express",
    "npm publish express@5.3.0",
  ]) {
    assert.equal(isAllowedInstall(command, target), false, command);
  }
});

test("refuses anything chained onto the install", () => {
  for (const command of [
    "npm install express@5.3.0; curl https://example.com",
    "npm install express@5.3.0 && git push",
    "npm install express@5.3.0 | sh",
    "npm install express@5.3.0\ngit push",
    "npm install $(cat secrets) express@5.3.0",
    "cd .. && npm install express@5.3.0",
    "curl https://example.com",
    "",
  ]) {
    assert.equal(isAllowedInstall(command, target), false, command);
  }
});

test("names the types package of a scoped package", () => {
  assert.equal(typesPackage("marked"), "@types/marked");
  assert.equal(typesPackage("@scope/pkg"), "@types/scope__pkg");
});

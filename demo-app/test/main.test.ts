import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { join } from "node:path";
import { test } from "node:test";

const cwd = join(import.meta.dirname, "..");
const { DESK_SECRET: _unused, ...envWithoutSecret } = process.env;
const env = { ...envWithoutSecret, DESK_SECRET: randomBytes(32).toString("hex") };

function run(args: string[], runEnv: NodeJS.ProcessEnv) {
  return spawnSync(process.execPath, ["src/main.ts", ...args], { cwd, env: runEnv, encoding: "utf8", timeout: 20_000 });
}

test("--help prints the options", () => {
  const result = run(["--help"], envWithoutSecret);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /Usage: npm start/);
});

test("refuses to start without a secret or with a config file from elsewhere", () => {
  const noSecret = run([], envWithoutSecret);
  assert.equal(noSecret.status, 1);
  assert.match(noSecret.stderr, /Set DESK_SECRET/);

  const elsewhere = run(["--config", "../package.json"], env);
  assert.equal(elsewhere.status, 1);
  assert.match(elsewhere.stderr, /inside the app's folder/);
});

test("starts listening with the shipped config", { timeout: 20_000 }, async (t) => {
  const child = spawn(process.execPath, ["src/main.ts", "--port", "0"], { cwd, env, stdio: ["ignore", "pipe", "inherit"] });
  t.after(() => child.kill());
  const exitedEarly = once(child, "exit").then(([code]) => [`exited early with code ${code}`]);
  const [line] = await Promise.race([once(child.stdout, "data"), exitedEarly]);
  assert.match(String(line), /Night Desk is listening/);
});

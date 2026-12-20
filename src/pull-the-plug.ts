// Kills the running crew the hard way, then watches it come back: npm run pull-the-plug
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { runningCrew } from "./crew.ts";
import { type LogEvent, readLog } from "./log.ts";

const root = join(import.meta.dirname, "..");
const WAIT_MS = 120_000;

const count = (events: readonly LogEvent[], kind: string) => events.filter((event) => event.kind === kind).length;

async function main(): Promise<void> {
  const crew = runningCrew(root);
  if (!crew) throw new Error("No crew is at work. Start one first with npm run test-night.");
  const log = join(crew.dir, "log.jsonl");
  const before = readLog(log);
  const saved = before.findLast((event) => event.kind === "step.saved");
  console.log(`The crew is at work as process ${crew.pid}, with ${before.length} events in its log.`);
  console.log(`Last saved step: ${saved ? `at ${saved.at}, next is "${String(saved.data.next)}"` : "none yet in this round"}.`);
  console.log("Pulling the plug (SIGKILL)...");
  process.kill(crew.pid, "SIGKILL");

  const starts = count(before, "crew.started");
  for (const deadline = Date.now() + WAIT_MS; Date.now() < deadline; await sleep(500)) {
    const now = readLog(log);
    if (count(now, "crew.started") === starts) continue;
    const back = now.findLast((event) => event.kind === "crew.started");
    console.log(`Back at ${back?.at} as process ${String(back?.data.pid)}, start number ${String(back?.data.start)} of the same night.`);
    console.log(`It goes on from: ${String(back?.data.resumesAt ?? "a new round")}.`);
    const pulls = now.filter((event) => event.kind === "pull.opened" && event.data.reused !== true);
    console.log(`Pull requests opened so far: ${pulls.length}, every one only once: ${new Set(pulls.map((event) => event.task)).size === pulls.length ? "yes" : "NO"}.`);
    return;
  }
  throw new Error("The crew did not come back within two minutes. Is the launcher (npm run night) still running?");
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}

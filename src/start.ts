// Starts the night: npm run night, or npm run test-night. If the crew process dies, it is started again and goes on
// from its last saved step. Ctrl+C stops the crew for good; the same command later goes on with the same night.
import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { runningCrew } from "./crew.ts";
import { loadEnvFile, readSettings } from "./settings.ts";

const QUICK_MS = 60_000;
const MAX_QUICK_DEATHS = 10;

async function main(): Promise<number> {
  const mode = process.argv[2] === "test" ? "test" : "night";
  const root = join(import.meta.dirname, "..");
  loadEnvFile(root);
  readSettings(mode, root);
  const other = runningCrew(root);
  if (other) throw new Error(`The crew is already at work (process ${other.pid}).`);

  // Keeps the Mac awake for as long as this launcher lives.
  const awake = spawn("/usr/bin/caffeinate", ["-i", "-s", "-w", String(process.pid)], { stdio: "ignore" });
  awake.on("error", () => console.error("caffeinate is not available, so this Mac may fall asleep."));
  // It waits for this launcher, so this launcher must not wait for it.
  awake.unref();
  let stopping = false;
  let crew: ChildProcess | undefined;
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.on(signal, () => {
      if (stopping) return;
      stopping = true;
      crew?.kill(signal);
    });
  }

  let quickDeaths = 0;
  for (;;) {
    const began = Date.now();
    console.log(`${new Date().toISOString()} The crew is starting (${mode}).`);
    const child = spawn(process.execPath, [join(import.meta.dirname, "main.ts"), mode], { stdio: "inherit" });
    crew = child;
    const [code, signal] = (await once(child, "exit")) as [number | null, string | null];
    if (code === 0) return 0;
    if (stopping) {
      console.log("Stopped. Run the same command to go on with this night.");
      return 130;
    }
    quickDeaths = Date.now() - began < QUICK_MS ? quickDeaths + 1 : 0;
    if (quickDeaths >= MAX_QUICK_DEATHS) {
      console.error(`The crew died ${quickDeaths} times in a row right after starting. Giving up.`);
      return 1;
    }
    const pause = Math.min(60_000, 2_000 * 2 ** quickDeaths);
    console.log(`${new Date().toISOString()} The crew died (${signal ?? `exit ${code}`}). Starting it again in ${pause / 1_000} seconds.`);
    await sleep(pause);
    if (stopping) return 130;
  }
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}

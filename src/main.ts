// The crew process itself. The launcher (start.ts) starts it, and starts it again if it dies.
import { join } from "node:path";
import { stopLeftover } from "./command.ts";
import { runNight } from "./crew.ts";
import { claude } from "./model.ts";
import { loadEnvFile, readSettings } from "./settings.ts";

process.env.OMEGA_TELEMETRY = "0";
const root = join(import.meta.dirname, "..");
loadEnvFile(root);
// A person stopping the crew also stops the command it is running, such as the mechanic, which has its own process group.
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.once(signal, () => {
    stopLeftover(join(root, ".night", "running.json"));
    process.exit(130);
  });
}
const settings = readSettings(process.argv[2] === "test" ? "test" : "night", root);
const dir = await runNight(settings, claude(settings));
console.log(`The shift is over. Report: ${join(dir, "handover.html")}`);

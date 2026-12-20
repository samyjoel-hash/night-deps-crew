// The crew process itself. The launcher (start.ts) starts it, and starts it again if it dies.
import { join } from "node:path";
import { runNight } from "./crew.ts";
import { claude } from "./model.ts";
import { loadEnvFile, readSettings } from "./settings.ts";

process.env.OMEGA_TELEMETRY = "0";
const root = join(import.meta.dirname, "..");
loadEnvFile(root);
const settings = readSettings(process.argv[2] === "test" ? "test" : "night", root);
const dir = await runNight(settings, claude(settings));
console.log(`The shift is over. Report: ${join(dir, "handover.html")}`);

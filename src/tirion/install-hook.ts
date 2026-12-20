// Tirion runs this for every permission it would have to ask a person about. Nobody is there at night, so it allows
// the one npm install the task is for and refuses the rest with a reason Tirion can act on.
// Usage: node install-hook.ts <package> <version> <decisions file>
import { appendFileSync } from "node:fs";
import { text } from "node:stream/consumers";
import { isAllowedInstall } from "./install-rule.ts";

const [name = "", version = "", decisionsFile = ""] = process.argv.slice(2);

function readRequest(raw: string): { tool: string; target: string } {
  const payload: unknown = JSON.parse(raw);
  const field = (key: string): string => {
    if (typeof payload !== "object" || payload === null) return "";
    const value: unknown = Reflect.get(payload, key);
    return typeof value === "string" ? value : "";
  };
  return { tool: field("tool_name"), target: field("target") };
}

const { tool, target } = readRequest(await text(process.stdin));
const allowed = name !== "" && isAllowedInstall(target, { name, version });
const refusal = name
  ? `Run it alone, with nothing chained to it: npm install ${name}@${version} --save-exact --ignore-scripts --no-fund --no-audit`
  : "This task needs no network and no new packages.";
const message = allowed ? "This is the install the task asks for." : `Nobody can approve this tonight. ${refusal}`;
if (decisionsFile) {
  appendFileSync(decisionsFile, `${JSON.stringify({ at: new Date().toISOString(), tool, target: target.slice(0, 500), allowed })}\n`);
}
console.log(
  JSON.stringify({
    hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: allowed ? "allow" : "deny", message } },
  }),
);

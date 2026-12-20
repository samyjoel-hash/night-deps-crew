// Tirion runs this for every permission it would have to ask a person about. Nobody is there at night, so it allows
// the one npm install the task is for and refuses the rest with a reason Tirion can act on.
// Usage: node install-hook.ts <package> <version>
import { text } from "node:stream/consumers";
import { isAllowedInstall } from "./install-rule.ts";

const [name = "", version = ""] = process.argv.slice(2);
const request: unknown = JSON.parse(await text(process.stdin));
const target: unknown = typeof request === "object" && request !== null ? Reflect.get(request, "target") : undefined;
const allowed = name !== "" && typeof target === "string" && isAllowedInstall(target, { name, version });
const refusal = name
  ? `Run it alone, with nothing chained to it: npm install ${name}@${version} --save-exact --ignore-scripts --no-fund --no-audit`
  : "This task needs no network and no new packages.";
const message = allowed ? "This is the install the task asks for." : `Nobody can approve this tonight. ${refusal}`;
console.log(
  JSON.stringify({
    hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: allowed ? "allow" : "deny", message } },
  }),
);

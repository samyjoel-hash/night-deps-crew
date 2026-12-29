// Claude Code runs this before every shell command. Nobody is there at night to ask, so it allows the demo app's checks
// and the one npm install the task is for, and refuses the rest with a reason Claude can act on.
// Usage: node command-hook.ts <package> <version>
import { text } from "node:stream/consumers";
import { isAllowedInstall, isCheck } from "./install-rule.ts";

const [name = "", version = ""] = process.argv.slice(2);
const request: unknown = JSON.parse(await text(process.stdin));
const input: unknown = typeof request === "object" && request !== null ? Reflect.get(request, "tool_input") : undefined;
const command: unknown = typeof input === "object" && input !== null ? Reflect.get(input, "command") : undefined;
const allowed = typeof command === "string" && (isCheck(command) || (name !== "" && isAllowedInstall(command, { name, version })));
const install = name ? ` and: npm install ${name}@${version} --save-exact --ignore-scripts --no-fund --no-audit (or its @types package)` : "";
const reason = allowed ? "The task needs this command." : `Only these commands may run tonight, each one alone: npm run check${install}. Use the file tools to read and edit.`;
console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: allowed ? "allow" : "deny", permissionDecisionReason: reason } }));

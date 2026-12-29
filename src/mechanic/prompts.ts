import { type Task, titleOf } from "../tasks.ts";
import { typesPackage } from "./install-rule.ts";

const RULES = `Rules:
- You are in demo-app/ already, and every command runs there. Work only in it. Never change anything under demo-app/test/: the tests describe the behaviour to keep.
- Do not weaken a check or a type to make an error go away, and keep every safety property the code has.
- Do not change the "scripts" in package.json.
- Run the checks with exactly "npm run check", without filters, so every test result is shown.
- Finish when "npm run check" passes. Do not commit, push or create branches.
- The npm commands named here are the only ones allowed. Read, search and edit with the file tools.
- Nobody is there to answer questions. If a command is refused, go on without it.`;

function goal(task: Task): string {
  if (task.type === "sonar") {
    return `Fix this SonarQube issue in ${task.file}, line ${task.line}:
${task.rule}: ${task.message}

Fix the cause the rule describes with the smallest sound change. Do not silence the rule with a comment. Add no dependency.`;
  }
  const types = typesPackage(task.name);
  return `${titleOf(task)} in demo-app/, then repair whatever the update breaks.

- Run this command alone: npm install ${task.name}@${task.to} --save-exact --ignore-scripts --no-fund --no-audit
- If ${task.name} now ships its own types and ${types} is installed, run this command alone: npm uninstall ${types}. If its types no longer fit, install an exact version of ${types} that does.
- Change no other dependency. Change the app's code only where the update needs it.`;
}

export function firstPrompt(task: Task): string {
  return `${goal(task)}\n\n${RULES}\n`;
}

/** Asks for another try, with what went wrong. The last try's changes are still in the working copy. */
export function repairPrompt(task: Task, problem: string): string {
  return `This task is under way, and the changes made so far are in the working copy:\n\n${goal(task)}\n\nIt is not finished. ${problem}\n\nFind the cause and fix it.\n\n${RULES}\n`;
}

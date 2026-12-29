import { APP } from "./git.ts";
import type { Task } from "./tasks.ts";
import { typesPackage } from "./mechanic/install-rule.ts";

export interface Manifest {
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  [field: string]: unknown;
}

/** Files a repair must not touch: anything but the app's source and its two package files. */
export function outOfBounds(files: readonly string[]): string[] {
  const allowed = new Set([`${APP}/package.json`, `${APP}/package-lock.json`]);
  return files.filter((file) => !allowed.has(file) && !file.startsWith(`${APP}/src/`));
}

function changedKeys(before: Record<string, string> = {}, after: Record<string, string> = {}): string[] {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((key) => before[key] !== after[key]);
}

/** What is wrong with a changed package.json, or undefined when it holds only the change the task is for. */
export function manifestProblem(task: Task, before: Manifest, after: Manifest): string | undefined {
  const rest = ({ dependencies: _d, devDependencies: _v, ...fields }: Manifest) => JSON.stringify(fields);
  if (rest(before) !== rest(after)) return "package.json changed outside its dependencies, which is not allowed.";
  const changed = [...changedKeys(before.dependencies, after.dependencies), ...changedKeys(before.devDependencies, after.devDependencies)];
  const allowed = task.type === "update" ? [task.name, typesPackage(task.name)] : [];
  const extra = changed.filter((name) => !allowed.includes(name));
  if (extra.length > 0) return `These dependencies changed but are not part of the task: ${extra.join(", ")}.`;
  if (task.type === "update" && after.dependencies?.[task.name] !== task.to) return `package.json does not have ${task.name} at exactly ${task.to}.`;
  return undefined;
}

/** Packages a lockfile would download from anywhere but the npm registry. */
export function strangeSources(lockfile: string): string[] {
  const { packages = {} } = JSON.parse(lockfile) as { packages?: Record<string, { resolved?: string }> };
  return Object.entries(packages)
    .filter(([, entry]) => entry.resolved !== undefined && !entry.resolved.startsWith("https://registry.npmjs.org/"))
    .map(([name]) => name);
}

/** A published problem in a package version. */
export interface Vulnerability {
  id: string;
  summary: string;
}

export interface UpdateTask {
  type: "update";
  id: string;
  name: string;
  from: string;
  to: string;
  step: "minor" | "major";
  fixes: Vulnerability[];
}

export interface SonarTask {
  type: "sonar";
  id: string;
  key: string;
  rule: string;
  file: string;
  line: number;
  severity: string;
  message: string;
}

export type Task = UpdateTask | SonarTask;

type Version = readonly [number, number, number];

function parseVersion(text: string): Version | undefined {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(text);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : undefined;
}

export function compareVersions(a: string, b: string): number {
  const [left, right] = [parseVersion(a), parseVersion(b)];
  if (!left || !right) throw new Error(`Cannot compare versions ${a} and ${b}.`);
  return left[0] - right[0] || left[1] - right[1] || left[2] - right[2];
}

/**
 * The next version to move to: the newest one with the same major version first, and only then the latest major.
 * Pre-releases are never picked.
 */
export function nextStep(current: string, versions: readonly string[], latest: string): { to: string; step: "minor" | "major" } | undefined {
  const major = parseVersion(current)?.[0];
  if (major === undefined || !parseVersion(latest)) return undefined;
  const newest = versions
    .filter((version) => parseVersion(version)?.[0] === major && compareVersions(version, latest) <= 0)
    .sort(compareVersions)
    .at(-1);
  if (newest && compareVersions(newest, current) > 0) return { to: newest, step: "minor" };
  return compareVersions(latest, current) > 0 ? { to: latest, step: "major" } : undefined;
}

export function updateTaskId(name: string, to: string): string {
  return `${name.replace(/^@/, "").replace("/", "-")}-${to}`;
}

/** Safest work first: updates within a major version, then SonarQube issues, then major updates. */
export function rankTasks(tasks: readonly Task[]): Task[] {
  const order = (task: Task) => (task.type === "sonar" ? 1 : task.step === "minor" ? 0 : 2);
  const fixes = (task: Task) => (task.type === "update" ? task.fixes.length : 0);
  return [...tasks].sort((a, b) => order(a) - order(b) || fixes(b) - fixes(a) || a.id.localeCompare(b.id));
}

/** One line that names the work: the commit message and the pull request title. */
export function titleOf(task: Task): string {
  return task.type === "update" ? `Update ${task.name} from ${task.from} to ${task.to}` : `Fix SonarQube issue ${task.rule} in ${task.file.split("/").at(-1)}`;
}

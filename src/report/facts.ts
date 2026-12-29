import type { LogEvent } from "../log.ts";
import { spentUsd } from "../model.ts";
import type { Task } from "../tasks.ts";

export interface TaskFact {
  title: string;
  reason: string;
  url: string;
  /** Set for a dependency update. */
  update?: { name: string; from: string; to: string; fixes: string[] };
  /** Source files whose code was changed, beside the package files. */
  repaired: string[];
  gate: string;
}

/** Everything the report may state. All of it is worked out from the log. */
export interface Facts {
  night: string;
  mode: string;
  startedAt: string;
  endedAt: string;
  runMs: number;
  idleMs: number;
  restarts: number;
  merged: TaskFact[];
  failed: TaskFact[];
  later: TaskFact[];
  needs: string[];
  fixes: number;
  agentUsd: number;
  spendCapUsd: number;
  modelCalls: number;
  planUsd: number;
  mechanicRuns: number;
  mainGate: string;
  mainGateFailed: string[];
}

const text = (value: unknown) => (typeof value === "string" ? value : "");
const number = (value: unknown) => (typeof value === "number" ? value : 0);
const strings = (value: unknown) => (Array.isArray(value) ? value.map(String) : []);

function taskFact(events: readonly LogEvent[], finished: LogEvent): TaskFact {
  const own = events.filter((event) => event.task === finished.task);
  const task = own.findLast((event) => event.kind === "task.picked")?.data.task as unknown as Task | undefined;
  const check = own.findLast((event) => event.kind === "check.finished" && event.data.ok === true);
  return {
    title: text(finished.data.title),
    reason: text(finished.data.reason),
    url: text(finished.data.url),
    ...(task?.type === "update" ? { update: { name: task.name, from: task.from, to: task.to, fixes: task.fixes.map((fix) => fix.id) } } : {}),
    repaired: strings(check?.data.files).filter((file) => file.includes("/src/")),
    gate: text(own.findLast((event) => event.kind === "gate.read")?.data.status) || "not asked",
  };
}

/** Time Scout spent with nothing to do: from each such wait to the next thing that happened. */
function idleTime(events: readonly LogEvent[]): number {
  return events.reduce((sum, event, index) => {
    const next = events[index + 1];
    const idle = event.kind === "waiting" && text(event.data.reason).startsWith("nothing to do");
    return idle && next ? sum + Date.parse(next.at) - Date.parse(event.at) : sum;
  }, 0);
}

export function gatherFacts(events: readonly LogEvent[]): Facts {
  const starts = events.filter((event) => event.kind === "crew.started");
  const [first] = starts;
  const end = events.findLast((event) => event.kind === "shift.ended") ?? events.at(-1);
  if (!first || !end) throw new Error("The log has no shift to report on.");
  const finished = new Map(events.filter((event) => event.kind === "task.finished").map((event) => [event.task, event]));
  const withResult = (result: string) => [...finished.values()].filter((event) => event.data.result === result).map((event) => taskFact(events, event));
  const merged = withResult("merged");
  const failed = withResult("failed");
  const gate = events.findLast((event) => event.kind === "gate.main" || event.kind === "survey.finished");
  const mainGate = text(gate?.data.status) || text(gate?.data.gate) || "unknown";
  const mainGateFailed = strings(gate?.data.failed ?? gate?.data.gateFailed);

  const needs = failed.map((task) => `${task.title}: the crew tried and gave up, so it needs your eyes.`);
  if (mainGate === "ERROR") needs.push(`The quality gate on main is failing: ${mainGateFailed.join("; ") || "SonarQube gave no details"}.`);
  if (events.some((event) => event.kind === "model.failed" && text(event.data.message).includes("spend cap"))) {
    needs.push("The agents reached their spend cap. Raise it in .env if you want the model to choose all night.");
  }
  if (events.some((event) => event.kind === "survey.failed")) needs.push("Scout could not finish a survey. See survey.failed in the log.");

  return {
    night: text(first.data.night),
    mode: text(first.data.mode),
    startedAt: first.at,
    endedAt: end.at,
    runMs: Date.parse(end.at) - Date.parse(first.at),
    idleMs: idleTime(events),
    restarts: starts.length - 1,
    merged,
    failed,
    later: withResult("later"),
    needs,
    fixes: merged.reduce((sum, task) => sum + (task.update?.fixes.length ?? 0), 0),
    agentUsd: spentUsd(events),
    spendCapUsd: number(starts.at(-1)?.data.spendCapUsd),
    modelCalls: events.filter((event) => event.kind === "model.started").length,
    planUsd: events.filter((event) => event.kind === "mechanic.finished").reduce((sum, event) => sum + number(event.data.planUsd), 0),
    mechanicRuns: events.filter((event) => event.kind === "mechanic.started").length,
    mainGate,
    mainGateFailed,
  };
}

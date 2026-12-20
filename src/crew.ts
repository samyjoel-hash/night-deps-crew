import { rmSync } from "node:fs";
import { join } from "node:path";
import type { ModelProvider } from "@future-agi/omega-core";
import { identify, isRunning, type ProcessId, stopLeftover } from "./command.ts";
import type { Crew } from "./crew-context.ts";
import { readJson, writeJson } from "./files.ts";
import { NightLog } from "./log.ts";
import { meteredModel } from "./model.ts";
import { openNight, saveState, workShift } from "./night.ts";
import { writeReport } from "./report/report.ts";
import { secretsOf, type Settings } from "./settings.ts";
import { Sonar } from "./sonar.ts";
import { savedStep } from "./workflow.ts";

export const lockFile = (root: string) => join(root, ".night", "crew.json");

/** Which crew is at work, if any. */
export interface CrewLock extends ProcessId {
  dir: string;
}

export function runningCrew(root: string): CrewLock | undefined {
  const lock = readJson<CrewLock>(lockFile(root));
  return lock && isRunning(lock) ? lock : undefined;
}

/** The last look at main's quality gate. If SonarQube cannot be reached, the report uses Scout's last survey. */
async function readMainGate({ settings, write }: Crew): Promise<void> {
  try {
    const { status, failed } = await new Sonar(settings.urls.sonar, settings.sonarToken, settings.sonarProject).mainGate();
    write("scout", "gate.main", { status, failed });
  } catch (error) {
    write("scout", "gate.main.unread", { message: error instanceof Error ? error.message : String(error) });
  }
}

/** Runs a whole night, or goes on with the one a crash interrupted. Returns the night's folder. */
export async function runNight(settings: Settings, model: ModelProvider): Promise<string> {
  const other = runningCrew(settings.root);
  if (other) throw new Error(`The crew is already at work (process ${other.pid}).`);

  const { dir, state } = openNight(settings);
  writeJson(lockFile(settings.root), { ...identify(process.pid), dir } satisfies CrewLock);
  const log = new NightLog(join(dir, "log.jsonl"), secretsOf(settings));
  const events = () => log.events();
  const crew: Crew = { settings, dir, endsAt: new Date(state.endsAt), write: log.write, events, model: meteredModel(model, settings.spendCapUsd, log.write, events) };
  try {
    const leftover = stopLeftover(join(settings.root, ".night", "running.json"));
    state.starts += 1;
    saveState(dir, state);
    log.write("crew", "crew.started", {
      night: state.id,
      mode: state.mode,
      start: state.starts,
      pid: process.pid,
      endsAt: state.endsAt,
      spendCapUsd: settings.spendCapUsd,
      resumesAt: state.current ? (savedStep(crew, state.round) ?? "the start of the round") : undefined,
      stoppedLeftover: leftover,
    });
    await workShift(crew, state);
    log.write("crew", "shift.ended", { tasks: Object.keys(state.settled).length });
    await readMainGate(crew);
    await writeReport(crew);
    state.finished = true;
    saveState(dir, state);
    return dir;
  } finally {
    log.close();
    rmSync(lockFile(settings.root), { force: true });
  }
}

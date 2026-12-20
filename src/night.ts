import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { type Crew, OutOfTime, waitUntil } from "./crew-context.ts";
import { readJson, writeJson } from "./files.ts";
import { Keeper } from "./keeper.ts";
import { shortlist, survey } from "./scout.ts";
import type { Mode, Settings } from "./settings.ts";
import { type Task, titleOf } from "./tasks.ts";
import { runRound, savedStep } from "./workflow.ts";

/** What a restarted crew needs to know about the night, beside the step it was in. */
export interface NightState {
  id: string;
  mode: Mode;
  startedAt: string;
  endsAt: string;
  /** Times the crew process started for this night. */
  starts: number;
  round: number;
  /** The tasks offered in the round under way. */
  current?: { tasks: Task[]; interruptions: number };
  /** Tasks that are over for tonight, by id. */
  settled: Record<string, "merged" | "failed" | "later">;
  finished: boolean;
}

const MAX_INTERRUPTIONS = 3;

const stateFile = (dir: string) => join(dir, "state.json");

export function saveState(dir: string, state: NightState): void {
  writeJson(stateFile(dir), state);
}

/** The unfinished night of this mode, or a new one. Starting the crew twice never starts a second night. */
export function openNight(settings: Settings, now = new Date()): { dir: string; state: NightState } {
  const runs = join(settings.root, "runs");
  for (const id of existsSync(runs) ? readdirSync(runs).sort().reverse() : []) {
    const state = readJson<NightState>(stateFile(join(runs, id)));
    if (state && state.mode === settings.mode && !state.finished) return { dir: join(runs, id), state };
  }
  const id = `${settings.mode}-${now.toISOString().slice(0, 16).replace(/[:T]/g, "-")}`;
  const state: NightState = {
    id,
    mode: settings.mode,
    startedAt: now.toISOString(),
    endsAt: new Date(now.getTime() + settings.shiftMs).toISOString(),
    starts: 0,
    round: 0,
    settled: {},
    finished: false,
  };
  saveState(join(runs, id), state);
  return { dir: join(runs, id), state };
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The task the interrupted round had chosen, read from the log. */
function chosenIn(crew: Crew, tasks: readonly Task[]): Task | undefined {
  const ids = new Set(tasks.map((task) => task.id));
  const picked = crew.events().findLast((event) => event.kind === "task.picked" && event.task !== undefined && ids.has(event.task));
  return tasks.find((task) => task.id === picked?.task);
}

/** Works through the night, one task at a time, until the shift ends. */
export async function workShift(crew: Crew, state: NightState): Promise<void> {
  const { settings, dir, endsAt, write } = crew;
  const keeper = new Keeper(crew);
  const save = () => saveState(dir, state);

  const finishRound = (task: Task, result: "merged" | "failed" | "later", reason: string, url: string) => {
    // Asked of the log, so a crash between this line and the save cannot record the result twice.
    const told = crew.events().some((event) => event.kind === "task.finished" && event.data.round === state.round);
    if (!told) write("keeper", "task.finished", { round: state.round, title: titleOf(task), result, reason, url }, task.id);
    state.settled[task.id] = result;
    delete state.current;
    save();
  };

  for (;;) {
    if (!state.current) {
      if (Date.now() >= endsAt.getTime() - settings.lastCallMs) break;
      if (Object.keys(state.settled).length >= settings.maxTasks) break;
      let tasks: Task[];
      try {
        tasks = shortlist(await survey(crew, keeper.git, keeper.sonar, new Set(Object.keys(state.settled))));
      } catch (error) {
        if (!(error instanceof OutOfTime)) throw error;
        write("scout", "survey.failed", { message: error.message });
        break;
      }
      if (tasks.length === 0) {
        write("scout", "nothing.to.do");
        if (settings.mode === "test") break;
        const next = Math.min(Date.now() + settings.idleMs, endsAt.getTime() - settings.lastCallMs);
        await waitUntil(crew, "scout", new Date(next), "nothing to do; Scout looks again later");
        continue;
      }
      state.round += 1;
      state.current = { tasks, interruptions: 0 };
      save();
    }

    const { tasks } = state.current;
    try {
      const { task, work } = await runRound(crew, keeper, state.round, tasks);
      finishRound(task, work.verdict === "go" ? "merged" : work.verdict, work.reason, work.url);
    } catch (error) {
      state.current.interruptions += 1;
      save();
      const reason = messageOf(error);
      write("crew", "round.interrupted", { round: state.round, reason, step: savedStep(crew, state.round) });
      if (state.current.interruptions < MAX_INTERRUPTIONS) {
        await waitUntil(crew, "crew", new Date(Date.now() + settings.pauseMs), "a short break before trying this step again");
        continue;
      }
      const task = chosenIn(crew, tasks) ?? tasks[0];
      if (!task) throw error;
      const work = await keeper.abandon(task, `the crew could not get through it: ${reason.slice(0, 300)}`);
      finishRound(task, work.verdict === "go" ? "merged" : "failed", work.reason, work.url);
    }
  }
}

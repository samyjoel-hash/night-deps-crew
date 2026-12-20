import { setTimeout as sleep } from "node:timers/promises";
import type { ModelProvider } from "@future-agi/omega-core";
import { RetryLater } from "./http.ts";
import type { LogEvent, Who, Write } from "./log.ts";
import type { Settings } from "./settings.ts";

/** What every part of the crew shares during one night. */
export interface Crew {
  settings: Settings;
  /** This night's folder in runs/. */
  dir: string;
  endsAt: Date;
  write: Write;
  events: () => LogEvent[];
  model: ModelProvider;
}

/** The shift is nearly over and what the task waits for is still not there. */
export class OutOfTime extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OutOfTime";
  }
}

const HEARTBEAT_MS = 5 * 60_000;
/** Work in hand may run over the end of the shift by this much, to leave nothing half done. */
const OVERTIME_MS = 10 * 60_000;

/** Waits, saying so in the log every few minutes, so a quiet crew never looks like a dead one. */
export async function waitUntil(crew: Crew, who: Who, until: Date, reason: string, task?: string): Promise<void> {
  while (Date.now() < until.getTime()) {
    crew.write(who, "waiting", { reason, until: until.toISOString() }, task);
    await sleep(Math.min(HEARTBEAT_MS, Math.max(0, until.getTime() - Date.now())));
  }
}

/** Repeats a step while the service it needs is down or over its limit. Anything else that goes wrong is passed on. */
export async function patiently<T>(crew: Crew, who: Who, task: string | undefined, step: () => Promise<T>): Promise<T> {
  const deadline = crew.endsAt.getTime() + OVERTIME_MS;
  for (let round = 0; ; round += 1) {
    try {
      return await step();
    } catch (error) {
      if (!(error instanceof RetryLater)) throw error;
      const until = error.until ?? new Date(Date.now() + crew.settings.pauseMs * 2 ** Math.min(round, 4));
      if (until.getTime() > deadline) throw new OutOfTime(error.message);
      await waitUntil(crew, who, until, error.message, task);
    }
  }
}

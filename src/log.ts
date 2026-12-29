import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, writeSync } from "node:fs";
import { dirname } from "node:path";

export type Who = "crew" | "scout" | "keeper" | "mechanic";

export type Json = string | number | boolean | null | Json[] | { [key: string]: Json | undefined };

export type Data = Record<string, Json | undefined>;

export interface LogEvent {
  seq: number;
  at: string;
  who: Who;
  kind: string;
  task?: string;
  data: Data;
}

export type Write = (who: Who, kind: string, data?: Data, task?: string) => LogEvent;

/** Hides every secret value, wherever it appears in a text. */
export function redact(text: string, secrets: readonly string[]): string {
  return secrets.reduce((clean, secret) => (secret.length >= 8 ? clean.replaceAll(secret, "[secret]") : clean), text);
}

/** Reads a log. A line cut short by a crash is skipped, never guessed at. */
export function parseLog(text: string): LogEvent[] {
  const events: LogEvent[] = [];
  for (const line of text.split("\n")) {
    if (line === "") continue;
    try {
      events.push(JSON.parse(line) as LogEvent);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
  }
  return events;
}

export function readLog(file: string): LogEvent[] {
  return existsSync(file) ? parseLog(readFileSync(file, "utf8")) : [];
}

/** The night's log: one JSON line per event, only ever added to, and on disk before the crew takes its next step. */
export class NightLog {
  readonly file: string;
  readonly #fd: number;
  readonly #secrets: readonly string[];
  readonly #now: () => Date;
  #seq: number;

  constructor(file: string, secrets: readonly string[] = [], now: () => Date = () => new Date()) {
    mkdirSync(dirname(file), { recursive: true });
    const before = existsSync(file) ? readFileSync(file, "utf8") : "";
    this.file = file;
    this.#secrets = secrets;
    this.#now = now;
    this.#seq = parseLog(before).at(-1)?.seq ?? 0;
    this.#fd = openSync(file, "a", 0o600);
    if (before !== "" && !before.endsWith("\n")) writeSync(this.#fd, "\n");
  }

  readonly write: Write = (who, kind, data = {}, task) => {
    this.#seq += 1;
    const event: LogEvent = { seq: this.#seq, at: this.#now().toISOString(), who, kind, ...(task ? { task } : {}), data };
    writeSync(this.#fd, `${redact(JSON.stringify(event), this.#secrets)}\n`);
    fsyncSync(this.#fd);
    return event;
  };

  events(): LogEvent[] {
    return readLog(this.file);
  }

  close(): void {
    closeSync(this.#fd);
  }
}

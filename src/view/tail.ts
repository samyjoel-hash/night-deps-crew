import { closeSync, existsSync, fstatSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import { type LogEvent, parseLog } from "../log.ts";

/** The log that was written to last, if any night has begun. */
export function latestLog(root: string): string | undefined {
  const runs = join(root, "runs");
  if (!existsSync(runs)) return undefined;
  return readdirSync(runs)
    .map((night) => join(runs, night, "log.jsonl"))
    .filter((file) => existsSync(file))
    .sort((a, b) => statSync(a).mtimeMs - statSync(b).mtimeMs)
    .at(-1);
}

/** Follows a log by reading what was added since the last look. It opens the file for reading only. */
export class Tail {
  readonly file: string;
  #offset = 0;
  #rest: Buffer = Buffer.alloc(0);

  constructor(file: string) {
    this.file = file;
  }

  next(): LogEvent[] {
    const fd = openSync(this.file, "r");
    try {
      const fresh = Buffer.alloc(Math.max(0, fstatSync(fd).size - this.#offset));
      this.#offset += readSync(fd, fresh, 0, fresh.length, this.#offset);
      const all = Buffer.concat([this.#rest, fresh]);
      const end = all.lastIndexOf("\n") + 1;
      this.#rest = all.subarray(end);
      return parseLog(all.subarray(0, end).toString("utf8"));
    } finally {
      closeSync(fd);
    }
  }
}

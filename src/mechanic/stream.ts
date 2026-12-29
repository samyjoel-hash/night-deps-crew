import { dirname, relative } from "node:path";
import type { Data } from "../log.ts";

/** What one line of Claude Code's JSONL means to the crew. */
export interface MechanicEvent {
  kind: "mechanic.says" | "mechanic.runs" | "mechanic.edit" | "mechanic.tests" | "mechanic.refused" | "mechanic.waits" | "mechanic.failed";
  data: Data;
}

export interface TestLine {
  name: string;
  ok: boolean;
}

function at(value: unknown, ...path: string[]): unknown {
  return path.reduce<unknown>((inner, key) => (typeof inner === "object" && inner !== null ? Reflect.get(inner, key) : undefined), value);
}

function textAt(value: unknown, ...path: string[]): string {
  const found = at(value, ...path);
  return typeof found === "string" ? found : "";
}

function numberAt(value: unknown, ...path: string[]): number {
  const found = at(value, ...path);
  return typeof found === "number" ? found : 0;
}

function listAt(value: unknown, ...path: string[]): unknown[] {
  const found = at(value, ...path);
  return Array.isArray(found) ? found : [];
}

/** Reads the result lines of Node's test runner. A failing test is printed twice, and is counted once. */
export function readTests(output: string): TestLine[] {
  const results = new Map<string, boolean>();
  for (const line of output.split("\n")) {
    const match = /^\s*([✔✖]) (.+?) \(\d[\d.]*ms\)/.exec(line);
    if (match?.[2]) results.set(match[2], match[1] === "✔");
  }
  return [...results].map(([name, ok]) => ({ name, ok }));
}

/** Splits a diff of several files into one diff per file. */
export function splitDiff(diff: string): { file: string; diff: string }[] {
  return diff
    .split(/^(?=--- )/m)
    .filter((part) => part.startsWith("--- "))
    .map((part) => {
      const [before = "", after = ""] = part.split("\n");
      const name = after.startsWith("+++ /dev/null") ? before : after;
      return { file: name.slice(4).replace(/^[ab]\//, "").split("\t")[0] ?? "", diff: part };
    });
}

/** Turns Claude Code's JSONL stream into events for the log, and keeps what the run cost and how it ended. */
export class StreamReader {
  sessionId = "";
  /** What the run would cost at API prices. The Claude plan covers it. */
  planUsd = 0;
  failure = "";
  completed = false;
  /** Set when the plan's quota is used up. */
  quotaResetAt: Date | undefined;
  outOfQuota = false;
  /** The working copy. Claude Code itself runs one level down, in the app. */
  #copy = "";
  readonly #commands = new Set<string>();

  read(line: string): MechanicEvent[] {
    let event: unknown;
    try {
      event = JSON.parse(line);
    } catch {
      return [];
    }
    switch (textAt(event, "type")) {
      case "system":
        return this.#readSystem(event);
      case "assistant":
        return listAt(event, "message", "content").flatMap((block) => this.#readBlock(block));
      case "user":
        return listAt(event, "message", "content").flatMap((block) => this.#readResult(event, block));
      case "rate_limit_event":
        return this.#readLimit(event);
      case "result":
        return this.#readEnd(event);
      default:
        return [];
    }
  }

  #readSystem(event: unknown): MechanicEvent[] {
    if (textAt(event, "subtype") === "init") {
      this.sessionId = textAt(event, "session_id");
      this.#copy = dirname(textAt(event, "cwd"));
    }
    if (textAt(event, "subtype") !== "api_retry") return [];
    return [{ kind: "mechanic.waits", data: { reason: textAt(event, "error") || "the model is busy" } }];
  }

  #readBlock(block: unknown): MechanicEvent[] {
    if (textAt(block, "type") === "text") {
      const text = textAt(block, "text").trim();
      return text ? [{ kind: "mechanic.says", data: { text } }] : [];
    }
    if (textAt(block, "type") !== "tool_use") return [];
    const command = textAt(block, "input", "command");
    if (command) this.#commands.add(textAt(block, "id"));
    const file = textAt(block, "input", "file_path");
    const what = command || `${textAt(block, "name")} ${file ? this.#short(file) : textAt(block, "input", "pattern")}`.trim();
    return [{ kind: "mechanic.runs", data: { what: what.slice(0, 2_000) } }];
  }

  #readResult(event: unknown, block: unknown): MechanicEvent[] {
    const id = textAt(block, "tool_use_id");
    const content = at(block, "content");
    const output = typeof content === "string" ? content : listAt(block, "content").map((part) => textAt(part, "text")).join("\n");
    const meta = listAt(event, "tool_result_meta").find((entry) => textAt(entry, "id") === id);
    if (textAt(meta, "permission_decision", "decision") === "reject") {
      return [{ kind: "mechanic.refused", data: { reason: output || "the night's rules do not allow it" } }];
    }
    if (this.#commands.has(id)) {
      const tests = readTests(output);
      return tests.length > 0 ? [{ kind: "mechanic.tests", data: { tests: tests.map((line) => ({ ...line })) } }] : [];
    }
    return this.#readEdit(at(event, "tool_use_result"));
  }

  #readEdit(result: unknown): MechanicEvent[] {
    const path = textAt(result, "filePath");
    if (!path) return [];
    const file = this.#short(path);
    const hunks = listAt(result, "structuredPatch").map((hunk) => {
      const range = (side: string) => `${numberAt(hunk, `${side}Start`)},${numberAt(hunk, `${side}Lines`)}`;
      return [`@@ -${range("old")} +${range("new")} @@`, ...listAt(hunk, "lines").map(String)].join("\n");
    });
    const isNew = textAt(result, "type") === "create";
    if (isNew) hunks.push(textAt(result, "content").trimEnd().split("\n").map((line) => `+${line}`).join("\n"));
    if (hunks.length === 0) return [];
    return [{ kind: "mechanic.edit", data: { file, diff: `--- ${isNew ? "/dev/null" : `a/${file}`}\n+++ b/${file}\n${hunks.join("\n")}\n` } }];
  }

  #readLimit(event: unknown): MechanicEvent[] {
    if (textAt(event, "rate_limit_info", "status") !== "rejected") return [];
    this.outOfQuota = true;
    const seconds = numberAt(event, "rate_limit_info", "resetsAt");
    if (seconds > 0) this.quotaResetAt = new Date(seconds * 1_000);
    return [];
  }

  #readEnd(event: unknown): MechanicEvent[] {
    this.planUsd = numberAt(event, "total_cost_usd");
    this.completed = textAt(event, "subtype") === "success" && at(event, "is_error") !== true;
    if (this.completed) return [];
    this.failure = textAt(event, "result") || listAt(event, "errors").map(String).join("; ") || textAt(event, "subtype") || "no reason given";
    return [{ kind: "mechanic.failed", data: { message: this.failure } }];
  }

  #short(path: string): string {
    return this.#copy && path.startsWith(`${this.#copy}/`) ? relative(this.#copy, path) : path;
  }
}

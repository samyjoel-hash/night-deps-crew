import type { Data } from "../log.ts";

/** What one line of Tirion's JSONL means to the crew. */
export interface TirionEvent {
  kind: "tirion.says" | "tirion.runs" | "tirion.edit" | "tirion.tests" | "tirion.refused" | "tirion.waits" | "tirion.failed";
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

function describeCall(data: unknown): string {
  const command = textAt(data, "arguments", "command");
  if (command) return command;
  const path = textAt(data, "arguments", "path");
  return path ? `${textAt(data, "name")} ${path}` : textAt(data, "name");
}

/** Turns Tirion's JSONL stream into events for the log, and keeps what the run cost and how it ended. */
export class StreamReader {
  sessionId = "";
  /** What the run would cost at API prices. The Claude plan covers it. */
  planUsd = 0;
  failure = "";
  completed = false;
  #text = "";

  #flush(): TirionEvent[] {
    const text = this.#text.trim();
    this.#text = "";
    return text ? [{ kind: "tirion.says", data: { text } }] : [];
  }

  read(line: string): TirionEvent[] {
    let event: unknown;
    try {
      event = JSON.parse(line);
    } catch {
      return [];
    }
    const data = at(event, "data");
    const type = textAt(event, "type");
    if (type === "text_delta") {
      this.#text += typeof data === "string" ? data : textAt(data, "text");
      return [];
    }
    return [...this.#flush(), ...this.#readOther(type, data)];
  }

  #readOther(type: string, data: unknown): TirionEvent[] {
    switch (type) {
      case "stream_header":
        this.sessionId = textAt(data, "session_id");
        return [];
      case "tool_call_started":
        return [{ kind: "tirion.runs", data: { what: describeCall(data).slice(0, 2_000) } }];
      case "tool_call_completed":
        return this.#readResult(data);
      case "approval_denied":
        return [{ kind: "tirion.refused", data: { tool: textAt(data, "tool_name"), reason: textAt(data, "reason") } }];
      case "provider_retry":
        return [{ kind: "tirion.waits", data: { reason: textAt(data, "message") || textAt(data, "reason") || "the model is busy" } }];
      case "failed":
        this.failure = textAt(data, "message");
        return [{ kind: "tirion.failed", data: { message: this.failure } }];
      case "session_usage":
        this.planUsd = numberAt(data, "cost", "estimated_usd_micros") / 1_000_000;
        return [];
      case "run_outcome":
        this.completed = textAt(data, "outcome", "status") === "completed";
        return [];
      default:
        return [];
    }
  }

  #readResult(data: unknown): TirionEvent[] {
    if (textAt(data, "status") === "Denied") {
      return [{ kind: "tirion.refused", data: { tool: textAt(data, "tool_name"), reason: textAt(data, "content", "error") || "the night's rules do not allow it" } }];
    }
    const events: TirionEvent[] = splitDiff(textAt(data, "content", "unified_diff")).map((edit) => ({ kind: "tirion.edit", data: { ...edit } }));
    const tests = readTests(textAt(data, "content", "stdout"));
    if (tests.length > 0) events.push({ kind: "tirion.tests", data: { tests: tests.map((line) => ({ ...line })) } });
    return events;
  }
}
